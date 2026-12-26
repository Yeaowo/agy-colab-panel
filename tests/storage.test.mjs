import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { writeJsonSafe } from '../sidecars/colab/accounts.mjs';
import {
  discoverStorageLocations,
  mergeAccountStores,
  mergeConfigObjects,
  mergeStorageSources,
  normalizeUserDirInput,
  resolveStorageState,
  saveSharedStorageDir,
  toWindowsDisplayPath,
} from '../sidecars/colab/storage.mjs';

function makeTmpDir(prefix = 'agy-storage-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('normalizeUserDirInput converts Windows paths under WSL and strips extended prefixes/quotes', () => {
  assert.equal(
    normalizeUserDirInput('C:\\Users\\Alice\\.gemini\\antigravity\\plugin_data\\agy-colab-panel', { wsl: true }),
    '/mnt/c/Users/Alice/.gemini/antigravity/plugin_data/agy-colab-panel'
  );
  assert.equal(
    normalizeUserDirInput('"\\\\?\\D:\\My Data\\测试目录\\"', { wsl: true }),
    '/mnt/d/My Data/测试目录'
  );
  assert.equal(
    toWindowsDisplayPath('/mnt/c/Users/Alice/.gemini/antigravity/plugin_data/agy-colab-panel'),
    'C:\\Users\\Alice\\.gemini\\antigravity\\plugin_data\\agy-colab-panel'
  );
  assert.equal(
    normalizeUserDirInput('\\\\wsl.localhost\\Ubuntu-22.04\\home\\alice\\.gemini\\antigravity\\plugin_data\\agy-colab-panel', { wsl: true }),
    '/home/alice/.gemini/antigravity/plugin_data/agy-colab-panel'
  );
  assert.equal(
    normalizeUserDirInput('\\\\wsl.localhost\\Ubuntu-22.04\\home\\alice\\.gemini\\antigravity\\plugin_data\\agy-colab-panel\\', { wsl: false, platform: 'win32' }),
    '\\\\wsl.localhost\\Ubuntu-22.04\\home\\alice\\.gemini\\antigravity\\plugin_data\\agy-colab-panel'
  );
});

test('discoverStorageLocations shows all 4 canonical slots across Windows and WSL without hiding empty Antigravity slot', () => {
  const root = makeTmpDir();
  try {
    const fakeWslHome = path.join(root, 'wsl-home');
    const fakeWinUsers = path.join(root, 'win-users');
    const fakeWinUser = path.join(fakeWinUsers, 'Alice');
    fs.mkdirSync(path.join(fakeWslHome, '.gemini'), { recursive: true });
    fs.mkdirSync(path.join(fakeWinUser, '.gemini'), { recursive: true });

    const wslLocs = discoverStorageLocations({
      localDataDir: path.join(fakeWslHome, '.gemini', 'antigravity', 'sidecar_data', 'agy-colab-panel', 'colab', 'data'),
      sharedDataDir: path.join(fakeWinUser, '.gemini', 'antigravity', 'plugin_data', 'agy-colab-panel'),
      homeDir: fakeWslHome,
      platform: 'linux',
      wsl: true,
      wslDistroName: 'Ubuntu-22.04',
      winUsersRoot: fakeWinUsers,
      useCmdProbe: false,
    });
    const labels = wslLocs.map((l) => l.label);
    assert.ok(labels.includes('WSL (Ubuntu-22.04) · Antigravity 目录'));
    assert.ok(labels.includes('WSL (Ubuntu-22.04) · Codex / 通用目录'));
    assert.ok(labels.includes('Windows (Alice) · Antigravity 目录'));
    assert.ok(labels.includes('Windows (Alice) · Codex / 通用目录'));
    assert.equal(wslLocs[0].label, 'Windows (Alice) · Codex / 通用目录');
    assert.equal(wslLocs[0].is_active, true);

    const winLocs = discoverStorageLocations({
      localDataDir: path.join(fakeWinUser, '.gemini', 'antigravity', 'plugin_data', 'agy-colab-panel'),
      sharedDataDir: path.join(fakeWinUser, '.gemini', 'antigravity', 'plugin_data', 'agy-colab-panel'),
      homeDir: fakeWinUser,
      platform: 'win32',
      wsl: false,
      wslHomesOverride: [{ distro: 'Ubuntu-22.04', wslUser: 'alice', homeDir: '\\\\wsl.localhost\\Ubuntu-22.04\\home\\alice' }],
    });
    const winLabels = winLocs.map((l) => l.label);
    assert.ok(winLabels.includes('Windows · Antigravity 目录'));
    assert.ok(winLabels.includes('Windows · Codex / 通用目录'));
    assert.ok(winLabels.includes('WSL (Ubuntu-22.04) · Antigravity 目录'));
    assert.ok(winLabels.includes('WSL (Ubuntu-22.04) · Codex / 通用目录'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('writeJsonSafe follows symlinks without breaking the symlink target', () => {
  const dir = makeTmpDir();
  try {
    const realFile = path.join(dir, 'real-accounts.json');
    const linkFile = path.join(dir, 'link-accounts.json');
    fs.writeFileSync(realFile, '{"version":1,"accounts":[]}', 'utf8');
    fs.symlinkSync(realFile, linkFile);

    writeJsonSafe(linkFile, { version: 1, accounts: [{ id: 'a@example.com' }] });

    assert.equal(fs.lstatSync(linkFile).isSymbolicLink(), true, 'symlink must remain a symlink after writeJsonSafe');
    const saved = JSON.parse(fs.readFileSync(realFile, 'utf8'));
    assert.equal(saved.accounts[0].id, 'a@example.com');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('mergeAccountStores deduplicates by email, keeps fresher token + non-empty refresh_token + custom labels', () => {
  const target = {
    version: 1,
    active_account_id: 'alice@example.com',
    accounts: [
      {
        id: 'alice@example.com',
        email: 'alice@example.com',
        label: 'work-a',
        access_token: 'old_tok',
        refresh_token: 'keep_refresh_a',
        expiry_date: 1000,
      },
    ],
  };
  const srcA = {
    version: 1,
    active_account_id: 'bob@example.com',
    accounts: [
      {
        id: 'alice@example.com',
        email: 'alice@example.com',
        label: 'alice',
        access_token: 'newer_tok_a',
        refresh_token: '',
        expiry_date: 5000,
        client_id: 'custom-cid-a',
      },
      {
        id: 'bob@example.com',
        email: 'bob@example.com',
        label: '主号B',
        access_token: 'tok_b',
        refresh_token: 'ref_b',
        expiry_date: 3000,
      },
    ],
  };

  const { store, addedCount, updatedCount } = mergeAccountStores(target, [srcA]);
  assert.equal(store.accounts.length, 2);
  assert.equal(addedCount, 1);
  assert.equal(updatedCount, 1);
  assert.equal(store.active_account_id, 'alice@example.com');

  const accA = store.accounts.find((a) => a.id === 'alice@example.com');
  assert.equal(accA.label, 'work-a', 'must preserve custom label over default email prefix');
  assert.equal(accA.access_token, 'newer_tok_a', 'must pick fresher access_token');
  assert.equal(accA.refresh_token, 'keep_refresh_a', 'must never drop non-empty refresh_token');
  assert.equal(accA.client_id, 'custom-cid-a', 'must fill missing custom client_id');

  const accB = store.accounts.find((a) => a.id === 'bob@example.com');
  assert.equal(accB.label, '主号B');
});

test('saveSharedStorageDir migrates empty target, adopts existing target without overwrite, and supports reset', () => {
  const root = makeTmpDir();
  try {
    const localDir = path.join(root, 'local');
    const emptyTarget = path.join(root, 'shared-empty');
    const existingTarget = path.join(root, 'shared-existing');
    fs.mkdirSync(localDir, { recursive: true });
    fs.mkdirSync(existingTarget, { recursive: true });

    writeJsonSafe(path.join(localDir, 'accounts.json'), {
      version: 1,
      active_account_id: 'a@test.com',
      accounts: [{ id: 'a@test.com', email: 'a@test.com', access_token: 't1', refresh_token: 'r1' }],
    });
    writeJsonSafe(path.join(existingTarget, 'accounts.json'), {
      version: 1,
      active_account_id: 'existing@test.com',
      accounts: [{ id: 'existing@test.com', email: 'existing@test.com', access_token: 't2', refresh_token: 'r2' }],
    });

    // 1. Empty target receives migration
    const mig = saveSharedStorageDir({
      localDataDir: localDir,
      currentSharedDir: localDir,
      targetDirRaw: emptyTarget,
      migrateIfEmpty: true,
      wsl: false,
    });
    assert.equal(mig.ok, true);
    assert.equal(mig.action, 'migrated');
    assert.ok(fs.existsSync(path.join(emptyTarget, 'accounts.json')));
    assert.equal(resolveStorageState({ localDataDir: localDir, wsl: false }).shared_data_dir, emptyTarget);

    // 2. Existing target is adopted without overwriting its accounts
    const adopt = saveSharedStorageDir({
      localDataDir: localDir,
      currentSharedDir: emptyTarget,
      targetDirRaw: existingTarget,
      migrateIfEmpty: true,
      wsl: false,
    });
    assert.equal(adopt.ok, true);
    assert.equal(adopt.action, 'adopted_existing');
    const adoptedAcc = JSON.parse(fs.readFileSync(path.join(existingTarget, 'accounts.json'), 'utf8'));
    assert.equal(adoptedAcc.active_account_id, 'existing@test.com');

    // 3. Reset clears pointer back to localDir
    const reset = saveSharedStorageDir({
      localDataDir: localDir,
      currentSharedDir: existingTarget,
      targetDirRaw: '',
      wsl: false,
    });
    assert.equal(reset.ok, true);
    assert.equal(reset.action, 'reset_default');
    assert.equal(resolveStorageState({ localDataDir: localDir, wsl: false }).shared_data_dir, localDir);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('mergeStorageSources backs up target, merges configs/accounts, and hides tokens in discovery previews', () => {
  const root = makeTmpDir();
  try {
    const localDir = path.join(root, 'local');
    const srcDir = path.join(root, 'src');
    const targetDir = path.join(root, 'target');
    fs.mkdirSync(localDir, { recursive: true });
    fs.mkdirSync(srcDir, { recursive: true });
    fs.mkdirSync(targetDir, { recursive: true });

    writeJsonSafe(path.join(targetDir, 'accounts.json'), {
      version: 1,
      active_account_id: 'one@test.com',
      accounts: [{ id: 'one@test.com', email: 'one@test.com', label: '一号', access_token: 'secret_a', refresh_token: 'ref_a' }],
    });
    writeJsonSafe(path.join(targetDir, 'config.json'), { keep_alive_enabled: true });

    writeJsonSafe(path.join(srcDir, 'accounts.json'), {
      version: 1,
      active_account_id: 'two@test.com',
      accounts: [{ id: 'two@test.com', email: 'two@test.com', label: '二号', access_token: 'secret_b', refresh_token: 'ref_b' }],
    });
    writeJsonSafe(path.join(srcDir, 'config.json'), { client_id: 'cid-merged', proxy_url: 'http://127.0.0.1:7890' });

    const res = mergeStorageSources({
      localDataDir: localDir,
      targetDirRaw: targetDir,
      sourceDirsRaw: [srcDir],
      setAsShared: true,
      wsl: false,
    });
    assert.equal(res.ok, true);
    assert.equal(res.total_accounts, 2);
    assert.equal(res.added_accounts, 1);
    assert.ok(res.backups.some((b) => b.startsWith('accounts.backup-')));

    const mergedCfg = mergeConfigObjects(
      JSON.parse(fs.readFileSync(path.join(targetDir, 'config.json'), 'utf8')),
      []
    );
    assert.equal(mergedCfg.client_id, 'cid-merged');
    assert.equal(mergedCfg.keep_alive_enabled, true);

    const locs = discoverStorageLocations({
      localDataDir: localDir,
      sharedDataDir: targetDir,
      homeDir: root,
      wsl: false,
      extraDirs: [srcDir],
    });
    const serialized = JSON.stringify(locs);
    assert.ok(!serialized.includes('secret_a'), 'discovery preview must never expose access_token');
    assert.ok(!serialized.includes('ref_a'), 'discovery preview must never expose refresh_token');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseDefaultClientSecret,
  parseSseMessages,
  selectActiveAccount,
} from '../sidecars/colab/google-colab-mcp.mjs';

test('parseSseMessages parses JSON-RPC messages from SSE frames', () => {
  const sse = [
    'event: message',
    'data: {"jsonrpc":"2.0","id":1,"result":{"ok":true}}',
    '',
    'data: [DONE]',
    '',
    'data: {"jsonrpc":"2.0","id":2,',
    'data: "result":{"tools":[]}}',
    '',
  ].join('\n');

  const msgs = parseSseMessages(sse);
  assert.equal(msgs.length, 2);
  assert.equal(msgs[0].id, 1);
  assert.deepEqual(msgs[1].result, { tools: [] });
});

test('selectActiveAccount prefers active_account_id and falls back cleanly', () => {
  const accountsFile = {
    active_account_id: 'second@gmail.com',
    accounts: [
      { id: 'first@gmail.com', access_token: 'tok-1', quota_project_id: 'proj-1' },
      { id: 'second@gmail.com', access_token: 'tok-2', quota_project_id: '' },
    ],
  };

  const active = selectActiveAccount(accountsFile);
  assert.equal(active.id, 'second@gmail.com');
  assert.equal(active.access_token, 'tok-2');

  const fallback = selectActiveAccount(null, { access_token: 'legacy-tok', refresh_token: 'legacy-ref' });
  assert.equal(fallback.id, 'default');
  assert.equal(fallback.access_token, 'legacy-tok');
});

test('parseDefaultClientSecret extracts installed or web OAuth client metadata', () => {
  const installed = parseDefaultClientSecret({
    installed: { client_id: 'cid-1', client_secret: 'csec-1', project_id: 'proj-1' },
  });
  assert.deepEqual(installed, {
    client_id: 'cid-1',
    client_secret: 'csec-1',
    quota_project_id: 'proj-1',
  });

  const empty = parseDefaultClientSecret(null);
  assert.deepEqual(empty, { client_id: '', client_secret: '', quota_project_id: '' });
});

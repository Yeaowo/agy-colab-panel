# Changelog

All notable changes to `agy-colab-panel` are documented in this file.

## [1.5.1] - 2026-12-27

### Added & Fixed
- **补齐 Windows 与 WSL 双向 4 目录完整识别与合并**：
  - 设置页「共享数据目录与多端合并」在 WSL 端与 Windows 原生端均完整展示 2×2 共 4 个标准槽位（`Windows Antigravity`、`Windows Codex/通用`、`WSL Antigravity`、`WSL Codex/通用`），不再隐藏空目录槽位，并保留每个位置的真实角色名称。
  - Windows 原生端通过 `wsl.exe -l --running -q` 仅探测已运行中的 WSL 发行版（`\\wsl.localhost\...`），兼顾毫秒级识别与不误唤醒已关机子系统；支持双向识别与转换 `\\wsl.localhost\...` 路径。

## [1.5.0] - 2026-12-26

### Added
- **Vercel / Linear 风云服务器控制台视图 + `[控制台 | 原版]` 一键切换**：
  - 保留官方原版界面 100% 无损回退能力，自动实时监听宿主 `--background` 同步深色/浅色主题。
  - 新增 **任务管理器风格持续监控曲线**（RAM / GPU 显存 / 磁盘 60 点滚动面积折线图、峰值、持续时长与 `localStorage` 持久化），释放实例增加两段式防误删确认。
  - 抢算力规格升级为 **单列可滚动硬件卡片**，按硬件算力严格降序（`H100 → RTX PRO 6000 (G4) → A100 → TPU v6e → L4 → TPU v5e → T4 → CPU`）；自动记录本机**实测 `CU/h`**（绿字高亮），未实测规格展示动态计费参考区间及当前账号**预计可运行时长**。
- **Antigravity + OpenAI Codex 双端原生插件支持**：
  - 新增零依赖独立本地 HTTP 宿主层（`sidecars/colab/host-runtime.mjs`、`ui-proxy.mjs`）与 Codex 原生清单（`.codex-plugin/plugin.json`、`.mcp.json`）及一键安装脚本 `npm run install:codex`。
  - `mcp-server.mjs` 支持脱离 Antigravity / WSL 自动拉起独立常驻守护进程（含 4 分钟后台保活），并新增 **`colab_panel_open`** 工具，一键弹出 440×860 无地址栏桌面独立控制台小窗。
- **内置官方 Google Colab MCP 自动鉴权桥（`google-colab`）**：
  - 新增 `sidecars/colab/google-colab-mcp.mjs`，自动复用面板 OAuth Token 与免 TUN 代理桥接 `https://colaboratory.googleapis.com/mcp`，开箱支持 `execute_code`、`create_session`、`list_runtimes` 等官方工具。
- **多端共享数据目录与一键智能合并**：
  - 新增 `sidecars/colab/storage.mjs`，实现「本机运行时隔离（`bridge.json` / `storage.json`）+ 共享账号配置目录（`accounts.json` / `config.json` / `token.json`）」双层架构。
  - 设置页新增「共享数据目录与多端合并」卡片：自动扫描本机 Antigravity、通用/Codex 与 WSL 对应的 Windows 用户目录（零用户名硬编码、WSL 自动转换 Windows 路径），支持热切换防覆盖与按邮箱无损去重智能合并（合并前自动备份 `accounts.backup-*.json`）。

### Changed & Fixed
- 修复停止排队后因历史日志框仍可见导致按钮卡在「停止排队」与规格卡片锁死的问题，优化终端日志逐行排版并提供静默最近记录关闭按钮。
- 修正浅色模式下 `html` 画布背景与全屏高度，修复窄侧边栏（360px）标题截断、曲线端点偏移与 Windows 并发写/软链写入稳定性。
- 更新 `plugin.json` 仓库地址与 Release 打包脚本（补齐 `scripts/install-codex.mjs`），新增「一句话让 AI 自动安装」文档说明；单元测试扩展至 32 项全部通过。

## [1.4.1] - 2026-12-15

### Changed & Fixed
- **修正实例 CU 费率展示策略，仅保留 Colab 实时准确值**：
  - 彻底移除主面板（`sidecars/colab/index.html`）与右侧「概览」嵌入面板（`sidecars/colab/native-overview.mjs`）中不准确的硬编码静态估算价目表与美元折算估算，抢算力规格下拉框不再展示未经验证的估算价格。
  - 新增 `sidecars/colab/pricing.mjs`（`resolveLiveRuntimeRate`），仅当账号当前恰好运行 1 台活跃实例且 `/tun/m/ccu-info` 返回的 `assignmentsCount <= 1`、存在有效 `consumptionRateHourly` 时，在实例卡片上展示 Colab 后端返回的精确实时速率（`CU/h`）及基于实时速率计算的已耗 CU；多实例并存或无法唯一归属时不展示误导性单台估算值（账号总览区仍持续展示实时总消耗速率）。
  - 递增概览注入脚本版本至 `1.19.0`，并新增 `tests/pricing.test.mjs` 单元测试覆盖实时费率归属边界与无静态价目表回归校验。

## [1.4.0] - 2026-12-09

### Added
- **多 Google Colab 账号管理、独立 OAuth 凭证与跨账号后台保活**（PR #2 by `@xiaojinlucky` 及后续增强）：
  - 新增向后兼容的 `accounts.json` 多账号持久化存储并镜像同步 `token.json`，旧版单账号用户升级时自动迁移且首次联网自动补全真实邮箱去重。
  - 支持**按账号独立配置 `client_secret.json` / `quota_project_id`**（也可一键复用默认 OAuth 凭证），支持随时取消授权（`POST /api/auth/cancel`）。
  - 按账号隔离运行态（Token 刷新互斥锁、CU 余额缓存、概览快照、实例指标缓存）；4 分钟后台保活循环按 400ms 错峰巡检所有已登录账号的运行中实例。
  - 统一跨账号实例视图：主面板与右侧「概览」面板均汇总展示全部已连接账号的运行中实例，并标注实例所属账号与定向续期/释放操作。
  - 内置 MCP 新增 `colab_accounts_switch` 工具，并为 `colab_panel_overview`、`colab_panel_specs`、`colab_sniper_start`、`colab_runtime_keepalive`、`colab_runtime_delete` 增加可选 `account` 参数（支持直接用非当前选中账号抢算力与管理实例）。
- **工程化校验、单元测试与 CI/CD 流水线**：
  - 新增零依赖 `scripts/check.mjs`（全量 `.mjs` 语法、HTML 内联脚本、动态注入脚本与清单一致性校验）和 `scripts/package-release.mjs`（构建 `agy-colab-panel.zip` 与 `SHA256SUMS.txt`）。
  - 新增基于 Node 内置 `node:test` 的 18 项单元测试套件（覆盖多账号存储/迁移/解析、独立 OAuth 持久化、回调幂等防护、概览嵌入兼容层、更新器、启动器、代理校验与 MCP 工具清单）。
  - 新增 GitHub Actions 跨平台 CI（`.github/workflows/ci.yml`）与标签自动发版 CD（`.github/workflows/release.yml`）。

### Changed & Fixed
- **重构双面板视觉与多账号交互体验**（`sidecars/colab/index.html`、`sidecars/colab/native-overview.mjs`）：
  - 对齐 Antigravity 2.0 原生中性暗/浅色极简风格，主面板升级为纵向账号卡片列表（带 `当前使用` / `独立 OAuth` 标识与内联添加账号抽屉），修复窄宽度下的横向溢出与裁剪问题。
  - 右侧「概览」嵌入卡片升级为紧凑监控 + 快捷抢算力布局：顶部常驻当前账号轻量下拉切换器与多账号总 CU 汇总，中部展示跨账号运行中实例与一键保活切换胶囊，底部保留紧凑抢算力控件，移除多余 OAuth 表单。
- **侧边栏与概览性能优化**：
  - 消除「概览」嵌入层 `MutationObserver` 的高频强制布局回流，改为热路径零布局退出与 `180ms` 防抖；Windows 快捷方式检测改为后台异步刷新与 10 分钟缓存，彻底解除打开侧边栏卡顿。
  - 主面板改为缓存快照秒开首屏、DOM 签名差分跳过无效重绘与自适应轮询；`accounts.json` / `config.json` 引入 `mtimeMs` 内存缓存，并增加上游概览请求并发去重与保活开关快速返回。
- **加固右侧「概览」嵌入兼容性与挂载安全**：
  - 过滤顶部标题栏与交互按钮容器，杜绝概览面板关闭时误挂载到窗口标题栏；补齐多策略语义锚点、HTTP/HTTPS 回环目标识别、热升级脚本版本校验、`contenteditable` 聊天输入框兼容与 CSS 变量回退。
  - 修复点击概览账号下拉按钮后因 `innerHTML` 重绘触发 `document` 冒泡误关闭的问题。
- **稳定性与边界修复**：
  - 修复 OAuth 本地 `/callback` 回调在重复请求或 keep-alive 连接复用下触发 `Cannot read properties of null (reading 'port')` 的问题，新增端口缓存与单次幂等复用锁。
  - 修复 Windows 并发写入 JSON 临时文件名冲突与 `EPERM`/`EBUSY` 偶发重命名失败问题；`mcp-server.mjs` 改为动态读取 `plugin.json` 版本号。

## [1.3.0] - 2026-12-03

### Added
- 新增免 TUN 独立代理（HTTP / HTTPS / SOCKS5 与 RFC 6455 WebSocket 隧道）与外部免 TUN 智能退让机制。
- 设置页新增「独立代理（免 TUN）」卡片，支持一键自动检测本地代理与直连连通性测试，即时生效无需重启。
- 在 `sidecar.json` 显式设置 `NODE_USE_ENV_PROXY=0`，加固 SOCKS5 代理兼容性。

## [1.2.0] - 2026-12-03

### Added
- 新增完整原生插件窗口（Aux Pane）与独立的右侧「概览」面板嵌入开关，双面板实时同步。
- 重构原生面板 UI、新增设置子视图、使用说明与抢算力成功后的乐观实例即时展示。

## [1.1.0] - 2026-11-30

### Added
- 新增 4 分钟独立后台保活循环、Sidecar 调试日志与内置 AI MCP 抢算力控制接口（PR #1 by `@Weifeng2Wu`）。
- 新增 GitHub Release 自动检查与一键热更新机制（`updater.mjs`）。

## [1.0.0] - 2026-11-26

### Added
- 首个正式版本发布：Google Colab OAuth 2.0 (PKCE) 登录、精确剩余 CU 余额与实例资源监控、自动排队抢算力。

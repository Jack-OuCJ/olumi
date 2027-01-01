---
name: olumi-dev-workflow
description: 在 olumi 开发验证、增量构建或打包、排查缓存或下载代理、升级 DSH、检查插件兼容性、提 PR、合入后同步原仓、部署本机 macOS 版或检查、轮换与恢复部署备份时使用。
---

# olumi 开发与本机交付

命令均从对应的 **olumi 产品仓根目录** 执行，先按 [package.json](../../../package.json) 核对 Node 和 pnpm 版本。只执行本次获准的阶段。开发或提 PR 不授权合并、同步原仓或发布；构建不授权安装、退出或重启。

## 工单工作区：开发与测试

1. 用 `git rev-parse --show-toplevel` 和 `git status -sb` 核对隔离工作区与工单分支。功能修改、测试、开发构建和插件候选验证都在这里完成。保留已有工作，不借用日用配置。
2. 需要完整源码时运行 `pnpm run engine:prepare`。核对 `.olumi/candidate.json` 的 `engine` 与[引擎锁](../../../engine/engine.lock.json)的 `commit` 一致。将候选的 `commit`、`tree` 依次与 `git -C .olumi/engine rev-parse HEAD 'HEAD^{tree}'` 比对。再到 `.olumi/engine/` 读该版本的 `AGENTS.md`、架构和实现。按[文件归属](../../../AGENTS.md#修改位置)回产品仓修改。上游升级另按[候选合并与导出步骤](../../../README.md#引擎升级)处理。
3. 改变组装内容后，检查源码、映射与补丁差异。组装自动更新候选，不把集成树写回引擎锁。意外不一致按[失败恢复](../../../README.md#失败恢复)排查。
4. 按影响运行定向测试。需要组合回归时，未提交用 `pnpm run verify --development`，干净提交用 `pnpm run verify`。

### 小改动与提交 PR

按改动选一个入口，连续迭代沿用同一工作区和命令。构建会自动组装。

- Web 或桌面构建：`pnpm run build:web --incremental` 或 `pnpm run build:desktop --incremental`。只试一个客户端插件可用 `pnpm run build:plugin models`（换成实际目录名），这会使完整构建记录失效；宿主搜索插件不走单包命令。
- 需要 macOS 验证包时，直接运行 `pnpm run package:mac --development`。核对 `Verified` 和 `.olumi/build.json` 中的 `mac-development`、集成树与提交。验证包不能部署。
- 复查 `git status -sb`、`git diff --check` 和待提交差异，包含必要的引擎锁变更，不带生成物。附定向检查结果和未验证项，从工单分支提交 PR。无需为提 PR 在原仓打包。

### 缓存判断与恢复

人工和 Worker 直接用产品仓命令。脚本默认查询当前用户的共享 pnpm store，不可用时回退到 `.olumi/pnpm-store`。仅在需要覆盖时设置 `OLUMI_PNPM_STORE_DIR`，不要搬移缓存或共用 `node_modules`。用 `pnpm store path` 对照安装记录的 `storeDir`，报告实际 `reused` 和 `downloaded`。

下载优先用显式 HTTP(S) 代理，未配置时在 macOS 读取已启用的本机回环代理。按[本地开发](../../../README.md#本地开发)设置代理和 `NO_PROXY`。有缺包时核对代理日志中的时间与目标域名；区分包下载和元数据请求。只报告脱敏结果，未观察到请求就注明未验证。

macOS 打包默认增量，旧参数 `--incremental` 仍有效。连续提交沿用同一检出、同一入口和 `.olumi/`。直接打包即可，脚本已组装引擎、判断缓存、核验成品并写回执。不要预跑 `build:desktop`、`verify` 或单包命令来预热，它们会替换或使上轮回执失效。

按日志报告实际命中和 `package:mac` 用时：

- `reuse: staged app`：同一集成提交的成品通过核验，跳过编译和打包。
- `rebuild: client` 或 `rebuild: typert, host`：脚本按映射选择包。修改 `modules/` 下已有的 TS/TSX 文件时，还会更新嵌入版本号的包和 Web。
- `reuse: primary-runtime`：沿用主运行时、vendor 和原生依赖归档。`desktop local pack` 分别报告公开包和私有包的复用、重打数。
- `reuse: dsh runtime`：生产依赖未变，只刷新变化包和运行时清单。新生成的应用仍做成品冒烟验证。

首次、切换入口、增删文件、依赖或工具变化时，按脚本判定重建。仅在排错或需要对照时加 `--full`，工单保留 `--development`。`Reusing verified` 仅说明 Electron 下载通过校验，全量也能命中。

首次需要从 npm 获取锁定的 Electron 元数据包，之后在 `.olumi/electron-cache/` 复核。ZIP 缺失或损坏会重新下载。元数据包摘要不符时先检查锁和依赖来源，确认没有任务占用后单独移出损坏的 `.tgz` 留查，让工具重新获取。

失败时保留日志和 `.olumi/previous-package-*`。先确认没有构建或部署占用；锁、链接或来源异常时停下查明原因。用独立于引擎 `node_modules` 的匹配版本 pnpm，必要时按[本地开发](../../../README.md#本地开发)设置 `OLUMI_PNPM_BIN`。修复后重跑原命令，不手改回执或把旧包放回暂存目录。

### Web 验证

优先复用本工作区加载了当前产物的开发服务。获准新启时，先完成组装，再把以下命令作为受管后台任务运行。测试原生目录选择器时省略 `--patch` 及路径。

```sh
pnpm run dev --patch "$PWD/.olumi/engine/apps/web/tests/pin-browse-picker.overlay.yml"
```

产品入口构建后用临时配置启动，不监听源码。修改后先停旧服务，更新组装内容并重新启动。按 `route-ego` 指引用 Ego Lite 打开终端实际输出的 URL，操作受影响流程，核对结果；不用已安装的 Desktop 代替。原生菜单、权限或更新行为无法覆盖时，及时说明缺口和所需的实机检查。

### 插件兼容性

升级引擎、更新插件或切换本机构建时，即使版本号相同也要检查。按配置档在本地保存记录，沿用上次未解决项。公开只报告脱敏结果。

1. **基线**：获准读取时，用 `plugin_manager` 分页取全 `list_bundles` 和 `list_plugins`。记录完整 DSH 版本和提交，逐项记内置、另装及链接包的来源与版本，区分用户停用、拒载和新故障。未取得基线要注明。
2. **候选**：组装后读 `.olumi/engine/packages/preset/agent-preset/skills/dsh-upgrade-plugin/SKILL.md`。按目标 DSH 版本检查 `engines.dsh`，未声明时查 DSH 的 `peerDependencies`。对照接口变化，在隔离配置用合成数据逐项验证启用能力，如恢复旧会话、调用工具或显示通知。空配置启动不算通过。若使用独立签名的 macOS Computer Use Helper，核对版本和 `helperPath` 实际指向。
3. **切换前**：核对本次目标和已测候选的输入是否一致。有变化就回工单补测。故障或缺测先停止切换，等修复通过或本人明确接受具体风险。仅有操作授权时不改源码或开关；获准修复时在对应源仓适配并复测，不改已安装副本或用版本豁免代替验证。
4. **实装后**：在实际配置档重取两份清单，核对加载副本和原开关，逐项复查关键操作。分别报告候选验证、安装结果和实机验证，列出修复版本与遗留项。

## 从工单 PR 到固定原仓

1. 验证通过后，从工单分支向远端默认分支提 PR。只要求交付 PR 就停在这里。合并须另获本人授权。同步前查远端 PR 的目标仓库、基分支和实际合入状态，记录合入提交，不能用工单 HEAD 或 PR 已关闭代替。
2. 获准同步后，从本机仓库登记定位固定原仓。核对真实根目录、`git worktree list` 和 `git remote -v`，用 `git ls-remote --symref origin HEAD` 确认默认分支。原仓须已在该分支且工作树干净。检查未跟踪文件、进行中的操作和 `.olumi/` 占用，保留本地工作与缓存。
3. 在原仓 `git fetch origin` 后核对远端分支尖端与获准目标。以 `main` 为例，`git merge-base --is-ancestor <合入提交> origin/main` 与 `git merge-base --is-ancestor HEAD origin/main` 都须成功。目标不明、另有未获准的提交、本地领先或分叉时停止，不强制重置、清理或暂存他人改动。
4. 仅用 `git merge --ff-only origin/main` 快进（默认分支不同则替换）。复核干净状态和完整 HEAD 与获准远端 SHA 一致。拉取不会更新隔离引擎或旧包。仅要求同步时报告版本即停。

## 固定原仓：正式构建与安装

**构建**。仅从上述固定原仓的干净目标提交构建。排除历史 Fork 或拆分分支覆盖，核对 `OLUMI_DSH_SOURCE` 与 `OLUMI_DSH_SPLIT`。引擎有本地改动、锁被占用或来源不符就停下保留现场。

运行 `pnpm run package:mac`。看到 `Verified` 后核对 `.olumi/build.json`：`command` 为 `mac`，`source.kind` 为 `clean`，`source.commit` 是获准产品 SHA。核对集成提交和树，记录 `artifacts.mac` 的路径、版本和摘要。首次验收该摘要时运行 `node tests/packaged-search.mjs`，它包含 `build:trace` 和搜索依赖加载检查，同一摘要已通过就沿用结果。仅构建到此为止，旧版保持运行；从打包到安装结束不并行组装或打包。

Worker 通过正式打包入口从产品提交独立重组，再复核包摘要。确认 `Release verified and saved` 对应获准提交。脚本自动把记录保存在 `~/.olumi-releases/`，用登录钥匙串核对文件身份与内容。缺记录、钥匙串不可用或核验失败时停止，排查后重新走获准的正式打包流程。不要从待部署回执补算预期值，也不要求机主处理摘要。

**安装**。只用固定原仓暂存包替换 `~/Applications/olumi.app`。在独立于 olumi 的 macOS 终端进入同一原仓，不用 `--from` 指向工单或其他检出。按[本机部署说明](../../../README.md#本机-macos-部署)核对备份参数和恢复条件。

1. 保持当前应用运行，确认插件切换前检查通过。运行 `pnpm run deploy:mac --check`，核对 `Verified` 行与获准目标。检查迁移影响及实际数据范围，补充插件目录或数据库后重新预检。看到「只读预检通过」才继续。
2. 提醒退出会中断任务，请机主先保存工作。按下节确认保留项。获准后在约定时间运行一次 `pnpm run deploy:mac --install`，数据参数与预检一致。请机主核对目标、备份范围、成功后的自动轮换和切换时间，由本人在独立终端输入 `确认切换`。禁止代输或用摘要代替授权。
3. 等终端显示「监测已就绪」，由机主在两分钟内亲自在 olumi 按 **⌘Q**，有弹窗点「退出」。保持终端打开，不代退、不强杀、不自行重开。
4. 脚本确认主程序和 Host 正常退出、关键目录停写后，冷备并校验副本与 SQLite 完整性，再交换应用并在后台自动重开一次。等安装包、运行版本和本机服务核验通过。恢复会话后核对本次备份目录的 `success.json`：安装路径、新 PID、产品提交、集成提交、版本和摘要须与本次运行及目标一致，再做插件实装复查。

拒绝、超时、目标变化、失败或缺少成功回执时立即停止。保留日志和备份，报告最后确认的阶段与安装状态，不沿用授权重试或自行回退。

## 部署备份与回退

部署前或处理备份时，按[部署备份说明](../../../README.md#部署备份)核对增量复制和恢复条件。成功收尾后只留一份旧应用，自动轮换默认保留最近 3 次受管成功部署，保留当前回退点和受保护项。

- 先用 `pnpm run backups list` 核对版本和占用。长期保留项须在部署前获准用 `keep` 标记，运行 `pnpm run backups preview` 确认 `KEEP`。逻辑字节数不能当作可释放量。
- 成功后用 `pnpm run backups check '<目录名>'` 核对回退版本。收尾或轮换中断时保留现场，报告已完成的步骤。检查不执行恢复；实际回退另获授权，先停机并保存新增数据。
- 独立轮换先把预览候选交机主确认，获准后才用该次 `token` 执行 `apply`，核对删除结果。预览过期重新确认。旧格式备份只读列单，未经逐项确认不删改。

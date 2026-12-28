# olumi

olumi 是基于 DeepSeek Harness（DSH）的独立产品，提供 Web 和桌面端，非 DeepSeek 官方发行版。维护者在本仓修改工作区分组和模型偏好等功能。构建时再组装指定版本的 DSH，无需手工维护整份引擎源码。功能范围见[产品规格](docs/spec.md)。

## 版本与源码

| 项目 | 声明与用途 |
| --- | --- |
| olumi `0.1.0+1` | [产品声明](product/product.json)记录版本和构建号。产品版本须与 [package.json](package.json) 一致。 |
| DSH `0.4.0-rc.1` | [引擎锁](engine/engine.lock.json)固定官方提交 `a27af8b` 和基础树 `baseTree`。插件兼容性按 DSH 版本判断。 |
| 集成树 `tree` | 组装后的预期 Git 树。`referenceTree` 仅用于对照原 Fork `3fccda9`，不作为重构后的验收值。 |

在[组装清单](engine/overlay.json)中查找文件归属。`files` 将 `plugins/` 下的独立包和 `modules/` 下的宿主适配代码映射到引擎。修改上游已有文件时，更新 `engine/patches/` 下对应的功能补丁和清单中的文件数。每个目标路径只能有一个来源。

新脚本、测试或说明文档需要随候选版本导出时，在 `support` 中逐个声明。导出命令不会自动收集这些目录下的其他文件。

## 本地开发

安装 Git 和 Node.js（`^24.22.3 || >=26.13.1`），使用 pnpm `11.28.5`。在产品仓根目录执行命令。首次组装通过 HTTPS 从官方仓库获取引擎，构建时按引擎的 pnpm 锁文件安装依赖。

如需使用本地资源，可设置以下环境变量：

| 变量 | 取值 |
| --- | --- |
| `OLUMI_DSH_SOURCE` | 可信本地 Git 仓库的绝对路径。须包含锁定提交，升级时还须包含目标标签。 |
| `OLUMI_DSH_SPLIT` | 可选的本地拆分分支完整提交号。与 `OLUMI_DSH_SOURCE` 配合使用，构建和复核时校验该检出干净、提交准确且整树与产品一致。 |
| `OLUMI_PNPM_BIN` | 指定版本的 pnpm 可执行文件的真实绝对路径，不接受符号链接。 |
| `OLUMI_PNPM_STORE_DIR` | pnpm 存储根目录的真实绝对路径，不含 `v11` 后缀，不接受符号链接。 |

组装并启动开发服务：

```sh
pnpm run engine:prepare
pnpm run dev
```

组装成功后，终端会打印集成树和集成提交，记录保存在 `.olumi/candidate.json`。按终端地址打开 Web，按 `Ctrl+C` 停止。开发服务使用临时配置，不自动打开浏览器。若需传入 `dev --patch`，只用可信普通文件的真实绝对路径。

若相邻的 `deepseek-harness` 目录已检出配套的拆分分支，在 olumi 仓运行以下命令联合构建和试用。先核对分支名和提交，再固定该提交。构建仍在隔离目录执行，记录中的 `source.split` 标明配套版本。两仓内容不一致时会停止，不会切换分支或覆盖本地修改。

```sh
git -C ../deepseek-harness status --short --branch
export OLUMI_DSH_SOURCE="$(cd ../deepseek-harness && pwd -P)"
export OLUMI_DSH_SPLIT="$(git -C "$OLUMI_DSH_SOURCE" rev-parse HEAD)"
pnpm run build:desktop
pnpm run build:trace
pnpm run dev
```

回到独立开发或试合并官方版本前，执行 `unset OLUMI_DSH_SOURCE OLUMI_DSH_SPLIT`。

修改产品源码后，先核对差异。只有预期的组装内容发生变化时，才运行以下命令更新 `tree`。检查锁文件差异后，重新启动开发服务。

```sh
pnpm run engine:refresh
git diff -- engine/engine.lock.json
```

## 内置插件

Web 和 Desktop 共用 `web-app` 组合。各包有独立的 Cordis 行，默认启用。包名使用引擎的工作区命名规则，版本跟随引擎锁。它们来自 olumi，不是官方发行包，不要发布到 npm。

| 包 | 作用 | 禁用后 |
| --- | --- | --- |
| [models](plugins/models/) | 模型快捷键和速度控件 | 保留普通模型选择和宿主速度协议。 |
| [preferences](plugins/preferences/) | 工作区直接打开与编辑器偏好 | 保留文件管理器和共享默认值。 |
| [workspace](plugins/workspace/) | 侧栏分区、拖排与按日归档 | 仍可浏览工作区，归档权限由宿主判断。 |
| [desktop-ui](plugins/desktop-ui/) | Dock 未读数和排除规则 | 清除角标，不修改已读状态。 |
| [input](plugins/input/) | Skill 查询优先和显式选择 | 候选回到来源声明的顺序。 |
| [agents](plugins/agents/) | 子 Agent 角色编辑 | 保留已保存的角色及执行限制。 |
| [codex](plugins/codex/) | Codex 授权界面 | 关闭授权交互，不删除凭据。 |
| [conversation](plugins/conversation/) | 保留最近的会话视图，控制侧栏开合 | 只呈现前台会话。 |

### 启停

将以下内容保存为独立的本地测试配置，例如 `disable-models.yml`。用 `olumi-<包名>` 指定组合行，不要改已安装的外部插件。

```yaml
- id: olumi-models
  disabled: true
```

```sh
pnpm run dev --patch "$PWD/disable-models.yml"
```

打开会话后，模型选择按钮仍在，模型菜单快捷键不再生效。停止测试服务，去掉覆盖再启动即可恢复。配置层的热重载取决于运行中的配置监听器。

### 单包构建

在产品根目录检查源码差异。新增文件须在组装清单中声明，目标为 `packages/client/olumi-<包名>/`。更新集成树后，以下命令只打包 `models`，不运行桌面打包或安装。

```sh
pnpm run engine:refresh
git diff -- engine/engine.lock.json
pnpm run build:plugin models
```

成功时输出包名和入口摘要。产物在 `.olumi/engine/packages/client/olumi-models/lib/`。单包重建只适用于本地开发，原完整构建记录随之失效。未改宿主接口时可单独更新开发目录中的包，再由开发服务加载。`build:plugin` 本身不启动监听器。

修改宿主接口或组合依赖后要重新构建。发布桌面版始终需要重新打包，不能用单包产物替换已安装应用。升级引擎时，核对每个内置包的版本和项目引用，并在候选目录中暂存必要的调整后再导出。

## 验证与构建

按需要选择命令。构建会自动组装引擎，不要直接编辑 `.olumi/engine/`。

| 命令 | 用途 |
| --- | --- |
| `pnpm test` | 运行产品仓脚本测试。 |
| `pnpm run verify --development` | 在有未提交改动时运行开发验证。 |
| `pnpm run verify` | 在干净的产品提交或导出快照上运行脚本测试。随后构建并执行专项回归。 |
| `pnpm run build:web` 或 `pnpm run build` | 构建并检查引擎产物。Web 入口为 `.olumi/engine/apps/web/dist/index.html`。 |
| `pnpm run build:desktop` | 另行构建桌面端，检查入口和应用身份。 |
| `pnpm run package:mac` | 仅在 macOS 的干净产品提交上暂存未签名的 `olumi.app`，不安装或替换应用。旧打包目录移至 `.olumi/previous-package-*` 保留，确认无需旧产物后可自行清理。 |
| `pnpm run build:trace` | 只复核并输出 `.olumi/build.json` 中的构建记录。输入或产物不匹配时，须手动重新构建。 |

## 本机 macOS 部署

仅在获准切换时部署。保持已安装的本地版运行，先保存工作。**部署会中断运行中的任务**。不要手动退出、双开或并行打包。新包沿用默认 Desktop 配置及插件启用状态，部署不安装插件。

1. 在产品仓根目录检查暂存包。下列两条命令都可追加 `--from <打包仓库绝对路径>`。只指定可信的 olumi 检出目录，脚本会使用其中的引擎和依赖。

   ```sh
   pnpm run deploy:mac --check
   ```

2. 核对 `Verified` 行中的路径和摘要，再请求本次部署。若还有 Host 未打开的 SQLite 库，逐个追加绝对路径。

   ```sh
   pnpm run deploy:mac
   ```

3. 查看 `Deployment record` 目录中的 `deployment.log`。在 10 分钟内用机主身份在 Desktop 普通聊天中单独发送确认行。脚本核实备份后请求正常退出，再按需替换应用。即使包完全相同，也会自动重开一次。普通退出不会重开。
4. 核对本次 `success.json` 中的应用路径和新进程号。没有回执时，先检查日志与运行状态，不要直接重试。保留 `backup/previous.app` 和数据库快照。回退前另行确认停机并保存新增数据，勿用快照覆盖正在使用的数据库。

## 失败恢复

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| `Product tree differs` | 组装结果与锁定树不符 | 核对清单和输入差异。恢复意外改动，不要用刷新命令跳过检查。 |
| 引擎目录检查失败 | 本地改动、基线错误或索引异常 | 停止相关进程，检查并备份改动。将 `.olumi/engine/` 移到仓外保留，重跑 `pnpm run engine:prepare`。 |
| `Cannot initialize engine` | 抓取或核对上游失败 | 保留 `.olumi/fetch-*` 诊断目录，核对来源和锁定提交后重试。 |
| `Busy or interrupted operation` | 另一进程正在运行或上次操作中断 | 核对 `.olumi/prepare.lock` 内的进程号。确认操作已结束后才移开残留锁，检查报错所指目录再重试。 |

## 引擎升级

1. 运行 `pnpm run engine:check` 查看标签。将下方 `<版本>` 替换为目标版本号，去掉 `dsh-v` 前缀。

   ```sh
   version='<版本>'
   pnpm run engine:check "$version"
   pnpm run engine:upgrade "$version"
   ```

2. 查看 `.olumi/upgrade-<版本>/.git/olumi.json`。按模块复核双方都改过的文件 `overlaps`，即使 Git 没有报告冲突也要检查。
3. 若有 `conflicts`，只在该候选目录解决冲突。用 `git add` 或 `git rm` 暂存确认过的改动，不要提交。原产品仓输入须保持不变，包括脚本和文档。
4. 回到产品仓根目录，检查候选目录的暂存差异。

   ```sh
   git -C ".olumi/upgrade-$version" status --short
   git -C ".olumi/upgrade-$version" diff --cached
   ```

5. 解决全部冲突，确认没有未暂存改动或未跟踪文件后再导出。导出时会重新核对远端标签，不要并行组装。

   ```sh
   pnpm run engine:export "$version"
   ```

6. 进入命令打印的 `.olumi/export-<版本>-<随机后缀>` 目录，运行 `pnpm run verify` 和 `pnpm run build:trace`。核对集成树与导出锁文件一致，再把审核过的差异带回产品仓，包含删除项。
7. 在升级记录中写明新旧标签和提交，附上集成树及冲突处理说明。列出验证结果和未覆盖项，记录保留或移除补丁的理由。

试合并和导出都不改原锁。升级中断或输入变更时，保留诊断目录。确认无进程占用后，将旧候选移到仓外再试。放弃升级时继续使用原锁和对应源码。

## 外部插件与安全

外部插件仍由 DSH 按现有配置加载，本仓不分发或迁移插件。桌面端沿用应用标识 `com.deepseek.harness`。验证插件时使用隔离配置和合成会话，不要接入真实账户或生产数据。权限检查和沙箱仍由引擎执行。

安装或部署须单独授权。不要提交个人配置或凭据，也不要上传会话记录。

## 许可

本项目采用 [MIT 许可证](LICENSE)。再分发时保留版权和许可声明。

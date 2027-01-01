# olumi

olumi 是基于 DeepSeek Harness（DSH）的独立产品，提供 Web 和桌面端，非 DeepSeek 官方发行版。维护者在本仓修改工作区分组和模型偏好等功能。构建时再组装指定版本的 DSH，无需手工维护整份引擎源码。功能范围见[产品规格](docs/spec.md)。

## 版本与源码

| 项目 | 声明与用途 |
| --- | --- |
| olumi `0.1.0+1` | [产品声明](product/product.json)记录版本和构建号。产品版本须与 [package.json](package.json) 一致。 |
| DSH `0.4.0-rc.1` | [引擎锁](engine/engine.lock.json)固定官方提交 `a27af8b` 和基础树 `baseTree`。插件兼容性按 DSH 版本判断。 |
| 集成树 `tree` | 组装后的完整 Git 树，记录在候选和构建回执中。锁中的 `referenceTree` 仅用于对照原 Fork `3fccda9`。 |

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
| `OLUMI_PNPM_STORE_DIR` | 优先使用的 pnpm 存储根目录。填写真实绝对路径，不含 `v11` 后缀，不接受符号链接。路径无效时停止构建。 |
| `HTTP_PROXY`、`HTTPS_PROXY` | 指定下载代理，如 `http://localhost:<端口>`。只接受不含凭据的 HTTP(S) 代理地址。未指定的协议可用 `ALL_PROXY` 补充。 |
| `NO_PROXY` | 逗号分隔的绕过列表，例如 `localhost,127.0.0.1`。`*` 表示全部直连。代理变量同名时小写优先。 |

未指定存储目录时，构建脚本用当前用户的 `pnpm store path` 查找共享依赖包。探测失败或目录不可用时，脚本提示并改用 `.olumi/pnpm-store`。每个检出都复制依赖到自己的 `node_modules`，源码和编译产物也各自保留。

macOS 本地打包仍用独立存储安装生产依赖。安装前，脚本从主工程选定的存储只读复制注册表包。包名、版本和完整性摘要必须与桌面锁文件一致。脚本逐文件校验，不复制本地归档记录或安装脚本的产物。缓存缺失时由 pnpm 正常下载。

构建优先使用有效缓存。未设置代理变量时，脚本在 macOS 上读取已启用的本机回环 HTTP(S) 代理。使用系统代理且未指定 `NO_PROXY` 时，脚本沿用可识别的系统例外。没有代理就直连。桌面打包的本机冒烟请求始终直连，避免把认证信息发给代理。

代理设置仅用于本次构建，不改系统代理或 pnpm 全局设置。

核实一次构建时，按以下三项检查：

- **依赖包**：对照 `pnpm store path` 和 `.olumi/engine/node_modules/.modules.yaml` 的 `storeDir`。看安装末行的 `reused` 和 `downloaded`。即使没有下载包，供应链校验仍可能请求元数据。
- **桌面生产依赖**：`desktop runtime: seeded` 显示复制的包数和来源。实际命中看随后生产安装的 `reused`，其中也包含本地包。出现 `reuse: dsh runtime` 时无需重新安装。
- **下载路径**：遇到缺包时，对照下载时间和本地代理日志中的目标域名。验证绕过时还要确认源站收到直连请求。仅看到环境变量不能证明请求经过代理。不要公开凭据或完整日志。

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

修改产品源码后，检查源码和组装清单的差异。重新组装只更新本地候选，不改引擎锁。旧命令 `engine:refresh` 与 `engine:prepare` 等效。

```sh
pnpm run engine:prepare
git -C .olumi/engine rev-parse HEAD 'HEAD^{tree}'
```

## 内置插件

Web 和 Desktop 共用 `web-app` 组合。下列客户端插件各有独立的 Cordis 行，默认启用。包名使用引擎的工作区命名规则，版本跟随引擎锁。它们来自 olumi，不是官方发行包，不要发布到 npm。

| 包 | 作用 | 禁用后 |
| --- | --- | --- |
| [models](plugins/models/) | 模型快捷键和速度控件 | 保留普通模型选择和宿主速度协议。 |
| [preferences](plugins/preferences/) | 工作区直接打开与编辑器偏好 | 保留文件管理器和共享默认值。 |
| [workspace](plugins/workspace/) | 侧栏分区、拖排与按日归档 | 仍可浏览工作区，归档权限由宿主判断。 |
| [ui](plugins/ui/) | 常驻公共控件、界面偏好和 Dock 未读数 | 各项增强单独关闭。关闭角标清零，不修改已读状态。 |
| [input](plugins/input/) | Skill 查询优先和显式选择 | 候选回到来源声明的顺序。 |
| [agents](plugins/agents/) | 子 Agent 角色编辑 | 保留已保存的角色及执行限制。 |
| [codex](plugins/codex/) | Codex 授权界面 | 关闭授权交互，不删除凭据。 |
| [conversation](plugins/conversation/) | 保留最近的会话视图，控制侧栏开合 | 只呈现前台会话。 |

开发页面时，按 [olumi UI 指引](.agents/skills/olumi-ui/SKILL.md)选择模板并运行隔离示例。[设计规范](DESIGN.md)说明公共控件的布局与状态。

公开构建默认不包含角色图集。仅官方免费版本可按[单独许可](plugins/ui/NOTICE.md)使用图集。获授权的构建者须将 `OLUMI_UI_ASSETS_DIR` 指向仓库外的原图目录（绝对路径）。构建和 `build:trace` 使用相同的输入，只读取 `claudegirl` 和 `knitgirl` 两个子目录，并按[摘要清单](scripts/ui-assets.json)核对每张图。切回公开构建前，执行 `unset OLUMI_UI_ASSETS_DIR`。

宿主插件 [search](plugins/search/) 通过预设加载。它让本地 `glob` 跳过不可能命中的目录，`glob` 和 `grep` 都读取工作区的 `.dshignore`。它随宿主构建，不用下方的客户端单包命令。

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

在产品根目录检查源码差异。新增文件须在组装清单中声明，目标为 `packages/client/olumi-<包名>/`。以下命令自动组装，只打包 `models`，不运行桌面打包或安装。

```sh
pnpm run build:plugin models
```

成功时输出包名和入口摘要。产物在 `.olumi/engine/packages/client/olumi-models/lib/`。单包重建只适用于本地开发，原完整构建记录随之失效。未改宿主接口时可单独更新开发目录中的包，再由开发服务加载。`build:plugin` 本身不启动监听器。

修改宿主接口或组合依赖后要重新构建。发布桌面版请使用打包入口，不能用单包产物替换已安装应用。升级引擎时，核对每个内置包的版本和项目引用，并在候选目录中暂存必要的调整后再导出。

## 验证与构建

按需要选择命令。构建会自动组装引擎，不要直接编辑 `.olumi/engine/`。

| 命令 | 用途 |
| --- | --- |
| `pnpm test` | 运行产品仓脚本测试。 |
| `pnpm run verify --development` | 在有未提交改动时运行开发验证。 |
| `pnpm run verify` | 在干净的产品提交或导出快照上运行脚本测试。随后构建并执行专项回归。 |
| `pnpm run build:web` 或 `pnpm run build` | 构建并检查引擎产物。Web 入口为 `.olumi/engine/apps/web/dist/index.html`。 |
| `pnpm run build:desktop` | 另行构建桌面端，检查入口和应用身份。 |
| `pnpm run package:mac` | 在 macOS 的干净产品提交上默认增量打包，暂存 `olumi.app`，不安装。工单验证加 `--development`，验证包不可部署。 |
| `pnpm run build:trace` | 只复核并输出 `.olumi/build.json` 中的构建记录。输入或产物不匹配时，须手动重新构建。 |

连续打包请沿用同一检出和入口。脚本核对上次成功回执，输出 `reuse: staged app` 时直接返回已验证的成品。只修改产品仓的备份或部署脚本时，打包仍更新来源记录，不触发重编。只改支持增量构建的现有模块 TS/TSX 源码时，脚本按包更新受影响的产物，生产依赖兼容时沿用已安装的依赖目录。

旧参数 `--incremental` 仍有效。需要全量对照时改用 `--full`，已校验的下载仍可使用。重新打包时，脚本将旧打包目录移至 `.olumi/previous-package-*`。确认不再需要旧产物后可自行清理。

## 本机 macOS 部署

功能开发和测试在工单工作区完成。确认 PR 已合入远端默认分支后，将本机固定原仓快进到获准的提交。正式版本只在该原仓运行 `pnpm run package:mac`，并从同一原仓安装。

正式打包时，Worker 从干净产品提交另取一份源码，在独立的 Git 仓库复算集成树。脚本复核安装包和产品输入后，自动保存发布记录（Release）。看到 `Release verified and saved` 才算成功。开发包不生成发布记录。

每份检出在 `~/.olumi-releases/` 有独立记录。目录权限为 `0700`，文件权限为 `0600`。macOS 登录钥匙串保存当前记录的文件身份和内容指纹。新一轮正式打包开始使用缓存前，旧记录失效。未通过核验的缓存成品不能直接沿用。

预检和安装自动核对发布记录与实际包，不再接受 `--expected` 或 `--approve`。机主无需保存或输入摘要。记录缺失、被替换或钥匙串不可用时停止。先排查原因，再从获准提交重新正式打包，不用待安装包或回执补写记录。

由机主手动退出，脚本只替换 `~/Applications/olumi.app`，保留配置和外部插件。保持现有本地版运行，不要并行打包或部署。**退出会中断任务**，请先保存工作。

1. 在独立于 olumi 的 macOS 终端中进入产品仓根目录。运行只读预检，核对 `Verified` 行中的包路径、产品和集成提交。

   ```sh
   pnpm run deploy:mac --check
   ```

2. 核对终端列出的停机备份范围。以下参数在预检和部署时应保持一致。补充参数后重新预检，直到看到「只读预检通过」。

    - 正式部署不使用 `--from`。该参数会加载另一份检出的引擎和依赖。
   - 默认备份 Desktop 配置、会话和附件，还包括已有的存储、状态、搜索缓存及 Electron 数据。逐个用 `--data-dir <绝对路径>` 补充独立的插件数据目录。只指定不重叠的真实目录，不要指定整个用户目录。
   - 脚本会盘点 Host 打开的 SQLite 库。其他需核验的库可逐个追加文件绝对路径。库必须在备份范围内；符号链接只保留链接本身。

3. 先按[部署备份](#部署备份)标记需要长期保留的版本。在约定的切换时间运行安装命令，沿用预检的数据参数：

   ```sh
   pnpm run deploy:mac --install
   ```

4. 请机主核对目标与备份范围。接受成功后的自动轮换，并同意现在切换时，由机主在终端输入 `确认切换`。其他输入取消安装，非交互终端不能确认。
5. 等终端显示「监测已就绪」，再在 olumi 中亲自按 **⌘Q**，如有原生弹窗就点「退出」。请在两分钟内完成，不用在终端输入「退出」。保持终端打开，不要自行重开应用。
6. 等待终端报告核验通过。脚本确认主程序和 Host 正常退出，在关键目录停止写入后冷备并检查 SQLite 完整性。交换应用后只在后台重开一次。应用和本机服务核验通过后，脚本在 `~/.dsh/backups/olumi-v2-<本次编号>/` 写入 `success.json`。

没有成功回执时，保留本次目录，核对终端最后一步和已安装版本。不要重试或自行重开。只有交换后新版校验失败且仍能确认停机和新旧包身份时，脚本才尝试换回已核验的旧版。启动后不自动回退。等待退出超时时，脚本仅在确认原进程仍在、未交换且暂存包无占用时回收本轮暂存包。

## 部署备份

每次成功部署都保留独立的旧应用和停机数据。备份不会串接前几次的目录，恢复时无需拼接增量包。

- 数据目录逐文件比对。脚本通过 macOS 命令行工具的 Python 3 调用 `clonefile`，从已核验的旧备份克隆内容相同的文件。写入任一版本不会修改另一版。没有可用基准或不支持克隆时，脚本改用普通复制。停写监测期间不从源目录克隆。
- 活动数据库及伴随文件每次单独复制。脚本仅在工作副本上恢复 WAL，另存经完整性检查的 `verified-*.sqlite`。历史状态库随原目录保存，不再为已识别的归档额外导出数据库。搜索和 Electron 缓存仍在备份内。
- 重开核验通过后，保留 `previous.app`，清除冗余的 `exchange.app` 和 `scratch`。脚本写入 `seal.json`，将这份成功记录纳入轮换。收尾异常时保留现场。轮换中断时，先核对列表和 `.olumi-rotation-*` 隔离目录，不要自行续删。

自动轮换保留最近 3 次有效的受管部署，另保留当前版本的回退点和标有 `KEEP` 的记录。被引用或占用的记录也保留。旧格式、独立插件和异常记录不参与轮换。清理旧格式备份须先列明具体范围，等机主确认后另行处理。

### 查看和保留

以下命令只读。将 `<目录名>` 换成 `list` 中的完整受管记录名，不传路径。`check` 复核回执和归档摘要，返回部署版本和回退版本 `previous`，不会启动应用或恢复数据。

```sh
pnpm run backups list
pnpm run backups check '<目录名>'
pnpm run backups preview
```

`preview` 列出当前候选 `candidates` 和每项的保留原因 `reasons`。新部署成功后，最近 3 次的范围会变化。应用缺失时仍可用 `list` 和 `check` 查找恢复点，无法确认当前版本时不清理。

`totalBytes` 和 `candidateBytes` 是可统计的逻辑字节数。`reusedBytes` 是克隆的文件长度。APFS 共享块会影响实际占用和释放量。

对于需要长期保留或由外部流程引用的记录，请在下一次部署前获准添加 `KEEP`。脚本只识别备份区内的链接文本和部署清单引用。执行后重新预览，确认保留原因包含 `KEEP`。

```sh
pnpm run backups keep '<目录名>'
```

### 手动轮换和回退

删除不可撤销。单独轮换前先预览，请机主确认全部候选。将 `<预览摘要>` 换成该次 `preview` 的 `token`，不是安装包摘要。脚本持部署锁重新核对，预览过期时停止。完成后对照 `removed` 和原候选，再查一次列表。

```sh
pnpm run backups apply '<预览摘要>'
```

手动回退须另行获准。先运行 `check` 核对目标版本，再停机并保存新增数据。按 `snapshot.json` 核对同一份 `previous.app` 和数据根目录。

先在隔离位置用对应的 `verified-*.sqlite` 验证恢复，避免混用旧 WAL 或覆盖在用数据库。符号链接只保存链接文本，另查外部插件目标。不要公开备份或本机清单。

## 失败恢复

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| `Stale candidate` | 组装输入或引擎检出与候选不符 | 核对清单和输入差异。先保存本地修改，再重新组装。 |
| `Build receipt differs from expected release` | 回执与独立发布记录不符 | 停止部署，核查获准版本和包来源。不要用当前回执替换预期值。 |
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

6. 进入命令打印的 `.olumi/export-<版本>-<随机后缀>` 目录，运行 `pnpm run verify` 和 `pnpm run build:trace`。核对集成树与导出时的 `Expected staged tree` 一致，再把审核过的差异带回产品仓，包含删除项。
7. 在升级记录中写明新旧标签和提交，附上集成树及冲突处理说明。列出验证结果和未覆盖项，记录保留或移除补丁的理由。

试合并和导出都不改原锁。升级中断或输入变更时，保留诊断目录。确认无进程占用后，将旧候选移到仓外再试。放弃升级时继续使用原锁和对应源码。

## 外部插件与安全

外部插件仍由 DSH 按现有配置加载，本仓不分发或迁移插件。桌面端沿用应用标识 `com.deepseek.harness`。验证插件时使用隔离配置和合成会话，不要接入真实账户或生产数据。权限检查和沙箱仍由引擎执行。

安装或部署须单独授权。不要提交个人配置或凭据，也不要上传会话记录。

## 许可

本项目采用 [MIT 许可证](LICENSE)。再分发时保留版权和许可声明。

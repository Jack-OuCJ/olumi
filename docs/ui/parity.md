# olumi UI 界面与操作对照

新功能从 [olumi UI 设计规范](../../DESIGN.md)接入。产品只维护 [olumi-ui](../../plugins/ui/)。以下清单以 Claude Style 0.23.5（`38346de5`）为迁入基准。公开构建不读取该仓库，不安装外置主题。控件、布局、设置和 Dock 仍由一个常驻插件提供。

## 范围与证据

改动前已在 `a02984d6` 记录外置主题 0.23.5 的基线。下表在同一集成提交 `3c7eb754` 上复测两种配置：外置主题运行时内置展示让出，内置版则未安装外置主题。外置版截图仅遮盖原品牌标记。

两边均使用 1440 × 960 的浅色页面、相同字体和 100% 页面缩放，关闭角色，减弱动效。样本包含 2 个项目、7 个非空会话和 8 次调用。

| 场景 | 外置主题 | 内置版 | 结果 |
|---|---|---|---|
| 工作台 | [概览](before-studio.png) | [概览](after-studio.png) | 7 个会话，8 条消息，88.1k Token，活跃 7 天 |
| 模型 | [近 7 天](before-range.png) | [近 7 天](after-range.png) | Flash 占 55.8%，Pro 占 44.2% |
| 聊天 | [首屏加载性能分析](before-session.png) | [首屏加载性能分析](after-session.png) | 两页均有工具状态、同一张表格、代码及本轮用量，展开后均为 30,720 Token |

上表取两边返回新会话且聚合就绪的状态。其他轮次中，外置版和内置版都曾显示 8 个会话。空白会话是否已计入会影响会话数，7 个非空会话的用量不变。书名随机轮换，用户消息的时间和操作按钮显隐也有差异。

内置版提高了统计标签和主按钮文字的对比度，且在工作区准备好后移除冷启动时的只读权限占位。完全权限和自动审查仍需宿主风险确认。实测浅色和深色默认主按钮对比度均为 5.63:1，悬停时分别为 6.52:1 和 7.38:1。工作台统计标签分别为 6.57:1 和 5.81:1。

原版 56 份功能清单中迁入 50 份。下表按[源码目录](../../plugins/ui/presentation/packages/client/src/features/)中的清单文件名列出。原有 101 项声明保留 83 项，新增 `homeStats`。完整选项、默认值、兼容值和各模式取值见[偏好表](../../plugins/ui/presentation/packages/contracts/src/prefs.ts)。[编译入口](../../plugins/ui/presentation/scripts/compile.mjs)按清单组合样式、控件、语言包和按需模块。

实测指在组装后的 Web 操作了所列场景。逻辑验证指模块或集成测试，不代表操作过整个界面。仅编译表示核对了清单、接入和构建，未实测该分支。没有逐个组合所有开关、语言和第三方插件。

| 界面与功能清单 | 复用与差异 | 验证范围 |
|---|---|---|
| `home-layout`、`home-ripple`、`hero-menu` | 工作台、经典或宿主首页，问候、活跃范围、六项统计、热力图、模型、换算和涟漪。关闭首页统计时停止首页请求 | 实测工作台、概览、模型、7 天、关停和恢复。经典页、涟漪和首页菜单的全部状态未逐项操作 |
| `workspace-switch`、`workspace-view`、`date-groups`、`active-first`、`active-shelf` | 工作区切换和分组、日期、活跃会话置顶与归档。删除只能调用宿主的已归档会话接口 | 实测项目和会话导航。逻辑验证归档删除和拒绝路径，未在真实工作区删除 |
| `sidebar-entries`、`sidebar-peek`、`sidebar-status`、`search`、`account-footer`、`quick-providers` | 保留侧栏布局、悬停、状态、入口、搜索分类及账户菜单。去掉账户彩蛋 | 实测从正文片段找到会话并按回车打开、账户进入设置。其他入口和供应商连接未逐项操作 |
| `header-band`、`header-visibility`、`session-title`、`view-tabs`、`surface`、`width-handle`、`rightbar-fit`、`bottom-panel-fit` | 顶栏、标题、对话与轨迹、布局尺寸和第三方界面让出 | 实测 Web 聊天页和右侧面板。桌面标题栏、第三方界面、拖动和底部面板仅编译 |
| `session-actions`、`session-panel`、`meter-ring`、`context-stats` | 用量、费用估算、上下文、产出和会话菜单。压缩使用已有命令 | 实测会话统计、上下文、缓存和费用。逻辑验证压缩，未向真实模型发起压缩 |
| `chat-history`、`chat-anchor`、`chat-follow`、`chat-reveal`、`chat-fold`、`chat-wait`、`chat-files`、`chat-diagrams` | 复用正文、气泡、代码、工具、文件、思考、跟随和按需图表。图表在隔离框架内运行，技能名为 `olumi-diagram` | 实测非空聊天、代码、表格和完成状态。逻辑验证隔离渲染器和技能开关。未遍历流式追踪、全部文件类型与图形语法 |
| `turn-nav`、`turn-files`、`row-skip`、`process-column`、`process-motion`、`question-card` | 回合导航、文件导航、跳过、过程布局、动画和提问卡片 | 实测已有工具回合。长会话导航、提问卡和过程动画组合仅编译 |
| `composer`、`composer-markdown`、`caret`、`send-flight`、`permissions` | 紧凑输入、实时预览、插入点、发送动效和权限卡。复用宿主编辑器，不重复显示默认目录。权限卡把选择交还原选择器 | 实测输入、长目录、完全权限确认和取消。逻辑验证锁定和自动审查确认。没有真实发送、修改审批策略或遍历全部动效 |
| `model-picker`、`effort-picker` | 模型描述、最近使用、速度与推理档位。移除峰谷徽标和倒计时 | 实测从 Flash 切到 Pro，方向键从 high 切到 max。逻辑验证原模型入口让出、历史记录和分组。未进行付费推理 |
| `settings`、`brand` | 通用、外观、对话、输入、侧栏和动效。使用 olumi 标记，保留自定义配色和本机字体 | 实测六页签、新建配色、连续改名、刷新、主题开关和迁移确认。逻辑验证显式新值优先、冲突保护和失败重试，未联测多个窗口 |
| `mascot` | 暖茶少女、大小姐，各 26 组动作。公开版缺图不请求，授权版从仓外引入 | 本机授权构建实测暖茶少女轻触和拖动回位，切换大小姐并预览、暂停思考动作。逻辑验证动作表和缺图降级。未逐帧检查全部动作 |

## 兼容与限制

- 原有的公共入口、设置与目录模板仍供 [Playground](../../examples/ui/README.md) 和正式页面共用。实测切换主题后示例草稿仍在，提交一次只增加一次，模拟失败后可重试。相同偏好下，两个页面的 8 个可用控件相对位置、宽高和 Tab 顺序一致。1280、760 和 375 宽的深浅色页面均无整页横向滚动，长目录保留完整标题。Dock 角标用独立开关和桥接，仅做逻辑验证，未在日用应用上操作。
- 分别模拟角色模块和统计请求不可用，另一项不会被停用。整个展示入口无法加载时，高级设置也不可用，但常驻的「界面与交互」和示例表单仍能打开。没有逐一注入所有模块的启动故障。高级字体与配色的输入法、拖动清理、保存拒绝与重试采用组件测试，未验证所有系统输入法。
- 外置主题运行时内置展示和对应服务让出。实测迁移预览、取消、再确认和待停用提示。旧配置不被覆写。历史用量由本机日志和现有用量记录汇总，写入独立目录。Widget Board 按授权调用 `olumi-ui:usage`，旧挂件如指定了旧提供方须更新引用，未接入实际挂件联测。
- 费用使用随版本提供的本地价格或自定义计费表，没有在线刷新。费用是估算值。通知和声音由独立插件负责。不提供自定义品牌上传或品牌预设、峰谷提示、封号彩蛋、消息回退、工作区快照与恢复，也不改写其他插件的样式表。宿主原有功能不变。
- 不分发旧品牌标识、专有字体、其他角色及角色工坊。代码和素材的许可不同，见[许可说明](../../plugins/ui/NOTICE.md)。原版中与专有字体相关的选项改用本机字体。旧的样式属性和部分入口名称仅为兼容，不是新插件的公共接口。

## 如何复查

从产品仓执行 `pnpm run build:web`。在 `.olumi/engine/` 运行以下定向检查，展示层和常驻层的测试使用不同的发现目录，两组都要执行。

```sh
node_modules/.bin/tsc -p packages/client/olumi-ui/presentation
node_modules/.bin/vitest run --config packages/client/olumi-ui/presentation/vitest.config.mjs
node_modules/.bin/vitest run packages/client/olumi-ui/tests packages/client/ui-permission-presets/tests/permission-select.client.spec.tsx
node --test packages/client/olumi-ui/presentation/scripts/compile.test.mjs
node --import tsx/esm scripts/verify-client-packages.ts
```

在隔离配置中分别打开外置主题与未安装外置主题的内置版，使用相同的非空会话、时间范围、字号和缩放。先在工作台选「模型 → 7 天」，再打开包含工具、表格和代码的会话，展开本轮用量。问候和换算书名会随机变化。对照结果只覆盖实际采样场景。

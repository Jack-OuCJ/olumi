# olumi UI 设计规范

设置页先展示字段名和当前值，说明文字帮助用户判断是否要改。新会话优先保留输入和发送，环境与目录可以换行。每个决策区域最多放一个主操作。主题开关只改变外观，页面保留草稿和焦点顺序。

## 公共入口

从 `@deepseek-ai/dsh-client-olumi-ui/client` 引入控件与布局。外置插件在 `dsh.client.external` 声明包名 `@deepseek-ai/dsh-client-olumi-ui`，沿用宿主 React。参见[示例清单](examples/ui/package.json)和[示例表单](examples/ui/client.js)。

页面提供本地化文案和业务回调。控件只保存展开状态和临时查询。页面持有候选值与已保存值，负责校验和异步请求。不要按主题给表单换 `key`，否则切换主题会清空输入。

## 扩展现有界面

新增插件只依赖 olumi UI。先从[公共控件](plugins/ui/src/client/components/index.ts)和[布局模板](plugins/ui/src/client/layouts/index.ts)选取已有实现。业务操作由原持有者处理。工作区、模型、权限和发送各保留一个可操作入口，不复制客户端状态，也不模拟点击另一个菜单。新会话的目录扩展可使用 `olumi.composer.directory`，只接收目录和标识，不能替宿主切换会话。

产品内修改现有展示时，从[功能清单](plugins/ui/presentation/packages/client/src/features/)找到对应模块。沿用它的设置、语言包、样式顺序和卸载函数。新选项在[偏好表](plugins/ui/presentation/packages/contracts/src/prefs.ts)声明，再由同一设置表单保存。跨功能复用的组件先在公共入口导出，再给正式页和 [Playground](examples/ui/client.js)传入不同数据与回调。外部调用者不要导入 `presentation/`，也不要依赖兼容旧插件的属性名、全局变量或类名。

宿主注入真实数据和操作。模块停用时释放所属插槽、计时器、监听器和浮层。异步结果到达时，如果页面已切换或原模块已卸载，就丢弃结果。会话正文和工具输出不能直接写入页面脚本。图表只在隔离框架渲染，不从网络加载代码。

## 布局选择

尺寸以缩放 100% 时的 CSS 像素计。按控件所在容器的宽度排版。即使窗口很宽，设置对话框的内容列也可能很窄。

| 场景 | 模板与内容 | 空间不足时 |
|---|---|---|
| 设置页 | `SettingsLayout` 接收 `title` 和内容，最大宽度 760。按任务用 `SettingsGroup` 分组 | `SettingsRow` 左侧放 `label` 和 `description`，右侧放控件。行宽不超过 460 时先显示标签，再显示控件和错误 |
| 表单对话框 | `Dialog` 默认宽 460，复杂选择器用 `wide` 扩至 640。标题和 `actions` 分别位于正文上下 | 保留宿主遮罩，两侧至少留 16。正文滚动，操作区允许换行 |
| 菜单与列表 | `ListRow` 左侧放 `icon`，中间放 `label` 和 `description`。尾部只放状态或操作 | 优先收窄说明，保留选中标记。省略的文字仍有完整文本和 `title` |
| 新会话 | `ComposerLayout` 最大宽度 720。`context` 放环境和目录，正文放编辑器，`model` 靠近 `send` | 宽度不超过 420 时 `tools` 单独占一行。角色不得覆盖编辑器或操作区 |

## 控件与交互

### 输入与选择

`Button`、`Input` 和 `Switch` 直接沿用 DSH。按钮默认不提交表单。只有提交操作使用 `type="submit"`，取消操作使用普通按钮。每个输入控件都要有可访问名称，不能只依赖占位文字。

| 任务 | 控件 | 调用约定 |
|---|---|---|
| 选择固定值 | `Select` | 传入 `label` 和当前 `value`。`options` 中每项的 `value` 唯一，`onChange` 返回所选值 |
| 搜索候选 | `Combobox` | 用 `emptyLabel` 解释无结果，保留搜索框。默认只允许选现有项 |
| 手动输入字体 | `Combobox` | 开启 `allowCustom` 后，去掉首尾空白的输入作为额外候选，排在匹配项之后。选择该项才提交手动值 |
| 切换目录或环境 | `ContextPicker` | 与 `Select` 使用相同选项。图标和文本由触发器居中排列 |
| 打开操作菜单 | `Popover` | 用 `trigger` 传按钮属性，配合 `open` 和开关回调。内容用 `items` 或 `MenuItemButton`，选中后的关闭由调用方控制 |

选择器支持点击或按方向键向下打开。菜单通过 DSH `Menu` 挂载 `MenuSurface`，由宿主按可用空间调整方向。搜索时按 Enter 选择第一项可用结果，输入法确认候选字时不选择。按 Esc 取消本次查询，焦点回到触发按钮。

### 对话框与反馈

`Dialog` 使用无默认标题的 `Modal`。页面传入 `open` 和 `onClose`，在 `actions` 中保留取消按钮，不再添加关闭叉。指定初始焦点时用 `data-modal-autofocus`，不要用 React 的 `autoFocus`。键盘焦点留在对话框内，关闭时回到发起控件。

| 状态 | 显示位置 | 用户能做什么 |
|---|---|---|
| 短提示 | `Tooltip` 或 `Toast` | 保持当前操作，不用关闭消息才能继续 |
| 内容为空 | `EmptyState` | 阅读原因，通过 `action` 执行下一步 |
| 保存中 | `StatusIndicator` 以 `state="ongoing"` 配合可见的 `label` | 查看进度。页面禁用重复提交，旧请求不得覆盖新选择 |
| 校验失败 | 选择器的 `error` 或 `SettingsRow` 的 `error`，只显示一次 | 保留输入，在原字段修改 |
| 请求失败 | `Feedback` 显示 `title` 和原因，用 `action` 提供重试 | 在原位置重试，等待时设置 `action.disabled` |

## 样式变量

页面和挂到 `body` 的浮层共用宿主变量。主题增强在两者的共同祖先上覆盖颜色和字体，关闭后撤销覆盖。不要读取外置主题私有变量，也不要在业务页面重复定义颜色。

### 默认配色参考

表中为公共控件的参考色。正式页面随当前配色、明暗模式和自定义方案变化，业务代码始终使用宿主变量，不把表中的色值写死到页面。主题增强关闭时从宿主取色。

| 用途 | 宿主变量 | 增强浅色 | 增强深色 |
|---|---|---|---|
| 画布 | `--dsw-alias-bg-base` | `#ffffff` | `#191919` |
| 侧栏 | `--dsw-specific-sidebar-fill` | `#fafafa` | `#1f1f1f` |
| 正文 | `--dsw-alias-label-primary` | `#161616` | `#fdfdfd` |
| 辅助文字 | `--dsw-alias-label-secondary` | `#70696b` | `#beb6b8` |

品牌基色为 `#d97757`。主按钮的 `--dsw-alias-button-primary-fill` 和 `--dsw-alias-label-primary-foreground` 必须成对确定，普通文字对比度至少 4.5:1。不要默认用白字。状态要有文字，不能只靠颜色传达。

### 字级与间距

[布局变量](plugins/ui/src/client/tokens/base.css)补充宿主缺少的尺寸。间距由父布局控制，页面不要逐项调整图标偏移。

| 用途 | 规格 |
|---|---|
| 文字 | 说明 12，控件 13，列表 14，输入正文 15，区块标题 16，页面标题 22。沿用 `--dsw-font-family` 和宿主字级，允许整体缩放 |
| 图标与文字 | `--olumi-gap-tight` 为 4，`--olumi-gap-inline` 为 8 |
| 内容分组 | 字段 `--olumi-gap-field` 为 16，区块 `--olumi-gap-group` 为 24，页面分区 `--olumi-gap-section` 为 32 |
| 圆角 | 普通组合控件 8，浮层 12，对话框 16，分别用宿主 `--dsw-radius-sm`、`--dsw-radius-md`、`--dsw-radius-lg`。菜单行用 `--olumi-menu-row-radius` 6，输入区用 `--olumi-composer-radius` 18 |
| 动效 | 浮层淡入用 `--olumi-popup-duration` 150 毫秒，展开不超过 250 毫秒。减少动态效果时取消位移与循环，保留状态文字 |

## 验收场景

1. 在 1280、760 和 375 宽度下分别检查浅色与深色。使用长目录和长标签，确认整页无横向滚动，焦点和主操作不被截断。
2. 在对话框内打开选择器。按一次 Esc 只收起菜单，再按一次关闭对话框。核对两次焦点返回的位置。
3. 使用中文输入法搜索字体，回车确认候选字不应提交表单。无结果时改搜 Maple Mono，检查代码样例，其他文字保持原字体。
4. 模拟保存失败，核对候选值和就地重试。重试成功后重新打开页面，核对已保存值。
5. 用同一构建和固定数据对照正式页面与开发预览。固定字体可用性和显示条件，关闭非必要动画。单个控件边界误差不超过 1 个 CSS 像素，焦点顺序和可执行操作一致。分别记录 Web 与 Desktop 的版本和结果。

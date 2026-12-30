# Claude Style 模型控件

在 olumi 中启用 Claude Style 的模型选择器后，点击模型名前的闪电即可切换速度。推理等级面板右上角也能调速，面板会保持打开。停用主题后，仍可在原生模型菜单中选择速度。

`openai-codex` 的 `gpt-6.2-sol` 支持三档，`gpt-6.3-astra` 支持标准和快速。`openai` 的同名模型没有闪电。调速只改变当前会话和该模型在这个提供方下的默认速度。

在最近使用的模型上悬停或用键盘聚焦，点击 **×** 即可移除记录。触屏直接显示 **×**。移除当前模型不会切换会话中的模型。可以立即撤销，也可以在 **更多模型** 中重新选择。

| 操作位置 | 原菜单 | 闪电调速与最近记录 |
| --- | --- | --- |
| 推理等级，浅色 | ![原推理等级](Before-light-effort.png) | ![面板与模型名前的标准档](After-light-effort.png) |
| 推理等级，深色窄屏 | ![原窄屏推理等级](Before-dark-effort.png) | ![窄屏的两处调速入口](After-dark-effort.png) |
| 模型菜单，鼠标悬停 | ![菜单内的速度入口](Before-light-menu.png) | ![悬停第二行时的移除按钮](After-light-menu.png) |
| 模型菜单，触屏 | ![触屏原菜单](Before-dark-menu.png) | ![每条最近记录都有移除按钮](After-dark-menu.png) |

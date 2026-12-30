# 会话文件预览与右键菜单

在 macOS 上，点击会话中的文件链接只会查看内容或文件信息。右键点击链接即可操作，无需先打开预览。侧边栏和浮窗使用相同的操作。

| 目标 | 预览和操作 |
| --- | --- |
| 应用包 | 查看应用信息，选择**打开应用**才会启动。Finder 选中整个应用包。 |
| 原生可执行文件 | 查看大小和架构。只能在 Finder 中定位或复制路径。 |
| 磁盘映像和安装包 | 查看文件信息，选择**打开**才会交给系统。 |
| 无法预览的普通文件 | 查看文件信息和原因。没有可用的关联应用时，仍可定位或复制路径。 |

本机桌面不可用时，可以复制路径。远程文件保留所属主机，不会交给本机打开或定位。

## 关联应用

olumi 按完整路径查询关联应用，不按扩展名共用答案。每次右键都会重新检查目标。菜单最多等待关联查询 300 毫秒，超时先禁用打开项。查询成功后更新该项，查询失败则清除旧答案。选择打开时，主机会复核应用和文件类型。

## 桌面对照

以下截图来自隔离的 macOS 桌面会话，窗口大小为 1320 × 820。`Calculator` 指向系统计算器，`Tool` 指向 `/usr/bin/true`。

| 场景 | Before | After |
| --- | --- | --- |
| 应用包，直接右键 | ![原菜单](Before-light-Calculator-menu.png) | ![打开应用和定位](After-light-Calculator-menu.png) |
| 应用包，侧边栏 | ![原目录报错](Before-light-Calculator-preview.png) | ![应用信息](After-light-Calculator-preview.png) |
| 可执行文件，右键 | ![原终端入口](Before-dark-Tool-menu.png) | ![仅定位与复制](After-dark-Tool-menu.png) |
| 可执行文件，侧边栏 | ![原打开按钮](Before-dark-Tool-preview.png) | ![文件信息与定位按钮](After-dark-Tool-preview.png) |

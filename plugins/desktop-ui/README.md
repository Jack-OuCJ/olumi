# olumi-desktop-ui

插件通过已有桌面桥接发布 Dock 未读数。只统计默认列表中符合条件且完成后未读的会话。折叠分组或临时筛选不改变计数。外部贡献仍可通过 `uiWorkspace.dockUnreadFilters` 排除会话，不会改写共享阅读状态。

没有原生桥接时不发送计数。卸载后停止订阅并清零角标。此插件不依赖 `olumi-workspace` 分区是否启用。

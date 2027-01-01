# olumi

olumi 是基于官方 DeepSeek Harness（DSH）的独立 Web 和桌面产品。本仓维护[产品声明](product/product.json)和定制代码，不跟踪整份引擎。开发、测试、升级引擎或插件、交付 PR、同步原仓或构建部署前，先读项目技能 [olumi-dev-workflow](.agents/skills/olumi-dev-workflow/SKILL.md)。不必先组装引擎。

## 修改位置

- [引擎锁](engine/engine.lock.json)固定官方版本、提交和 `baseTree`。`referenceTree` 只对照历史 Fork。集成树 `tree` 只写入候选和构建回执，不随功能改动更新引擎锁。完整源码在当前检出组装后的 `.olumi/engine/`，仅用于阅读和验证。
- 优先用 DSH 扩展点。[八个内置插件](README.md#内置插件)在 `plugins/`，由 Web 和 Desktop 共用。`modules/` 负责宿主适配，`desktop/` 放桌面定制。外部插件由运行配置加载，在各自源仓维护。
- [组装清单](engine/overlay.json)的 `files` 映射产品独有文件。扩展点无法满足时，才在 `engine/patches/` 按功能维护最小上游补丁，说明原因，核对清单文件数。每个目标只保留一个来源。权限、沙箱和会话生命周期仍由引擎控制。
- `scripts/` 提供组装、验证和打包入口。构建输入与运行配置分开；本机配置、凭据和会话数据不入仓。项目技能也不注入引擎；修改 `.agents/skills/` 下的正文时，同步 `.claude/skills/` 下的同名实体副本并比对内容。

# 工作区搜索

在当前工作区根目录创建 `.dshignore`，让本地 `glob` 和 `grep` 跳过指定文件。无需修改 `.gitignore`。修改或删除规则后，下次搜索就会生效。

```gitignore
# 所有层级的缓存目录
cache/
local.env
/root-only.txt

*.log
!keep.log
```

`local.env` 匹配任意层级的同名文件或目录，`/root-only.txt` 只匹配根目录。空行和以 `#` 开头的行不生效。规则按顺序匹配，后面的 `!keep.log` 恢复同名文件。已排除的目录不会遍历，要恢复其中的文件，请先恢复父目录。

## 搜索范围

- `work/*/*/TICKET.md` 只在 `work` 内向下查三层。`outputs/olumi*/**/*` 保留任意递归深度。文件名模式仍递归。复杂模式和显式 `path` 不做深度优化，搜索根和符号链接行为由原工具决定。
- 指定目录仍应用规则。要查看被忽略的文件，可给 `path` 传入具体文件名，或直接用 `read`。要搜索整个被忽略的目录，可暂时注释相应规则。忽略规则不控制文件访问权限。
- 支持常用 Git 风格规则，不是完整 Git 解析器。带正向筛选时，例外只恢复能确认符合查询的文件，如 `**/*.ts` 中的 `!keep.ts`。复杂通配符交集无法确认时不恢复。`glob` 仍排除版本控制目录。没有规则时保留各工具原有的隐藏文件和 Git 忽略行为。
- 请使用至多 16 KiB 的普通 UTF-8 文件。插件跳过链接。没有正向筛选又需要例外时，插件把规则写入私有临时文件，进程结束后清理。

如果工具返回 `SEARCH_FAILED` 并提示 `ripgrep launch failed`，请查看宿主日志中的 `.dshignore` 警告。检查文件权限和大小，或精简规则，让展开的参数不超过 32 KiB。原工具把启动前的错误归为同一类，修正后可直接重试。

## 预设配置

Web 和 Desktop 的 `standard`、`cordis`、`ptc` 预设及其继承者使用下列搜索行。SDK 的对应预设使用同一声明。`chat` 和 `minimal` 没有搜索行。独立的 `base` 搜索仍用原版。

```yaml
- id: tool-fs-search
  name: '@deepseek-ai/dsh-olumi-search'
  config:
    sampleOverCapGlobResults: false
    enabled: true
```

在预设的 `config.plugins` 内替换现有搜索行，不要追加第二行或覆盖其他配置。自定义预设若仍指向原版包，插件不会接管。

`enabled` 默认是 `true`。改为 `false` 后重载配置，**新会话**使用原版搜索。已有会话继续使用原配置。禁用整行会移除工具。

宿主只在原搜索插件的子作用域调整本地 ripgrep 参数。`exec.host` 仍调用原版 `execHosts`，不传本地路径或规则。远端和未声明本地执行能力的进程提供者不使用这两项增强。

## 验证

在产品仓完成 `pnpm run build:web` 后执行。预设测试加载真实组合，用内存会话执行工具，不启动浏览器或桌面窗口。远端测试使用模拟后端。性能脚本交替运行原版命令和插件命令，预热后输出七次耗时的中位数。

```sh
cd .olumi/engine
pnpm exec vitest run packages/fs/olumi-search/tests
node --import tsx/esm ../../tests/search-presets.mjs
node --import tsx/esm packages/fs/olumi-search/tests/search.perf.ts
```

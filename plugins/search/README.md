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

## 代码检索

已知字面量用 `grep`，找文件用 `glob`。下列只读工具只查本地工作区。它们不记录编辑前的读取版本，修改代码前仍需 `read`。

| 工具 | 参数示例 | 返回内容 |
|---|---|---|
| `code_outline` | `{"file_path":"src/store.ts","depth":2}` | 按源码顺序列声明和签名。`depth` 从 1 开始，默认不限层级。 |
| `code_symbol` | `{"file_path":"main.ts","line":2,"column":12,"include_body":true}` | 按位置查定义。`include_body` 默认关闭，只对唯一声明返回源码。 |
| `ast_grep` | `{"path":"src","language":"ts","pattern":"$OBJ.save($$$ARGS)"}` | 返回匹配位置及最多 240 个 UTF-16 单元的片段。`$OBJ` 匹配单个表达式，`$$$ARGS` 匹配零个或多个实参。 |
| `code_references` | `{"file_path":"src/store.ts","line":2,"column":3,"mode":"references"}` | 默认区分定义和引用。查实现时传 `implementations`。 |
| `code_diagnostics` | `{"file_path":"main.ts","start_line":1,"end_line":20}` | 默认查整个文件，行范围包含两端。只有 `ok` 且列表为空才表示范围内无诊断。 |

只知道名称时，给 `code_symbol` 传 `{"path":"src","name":"save"}`。简单名或限定名都按声明精确匹配。遇到 `ambiguous`，用候选的 `path` 作为 `file_path`，连同行列重查。匿名声明或复杂解构不一定能提取。

结果的 `scope` 表示检索范围，`results` 内的路径相对工作区。行号和 UTF-16 列号从 1 开始，结束位置不包含在内。每页最多 50 条、16 KiB，宿主限制更严时取较小值。`truncated` 为真时，保留原参数，把 `next_offset` 传给 `offset`，或把 `next_body_offset` 传给 `body_offset`。这两种偏移量都从 0 开始。

| 语言 | 结构模式 `language` | 定义、引用与诊断 | 实现 |
|---|---|---|---|
| TypeScript、TSX | `ts`、`tsx` | TypeScript 5.9.3 | 支持 |
| JavaScript、JSX | `js`、`jsx` | TypeScript 5.9.3，遵循项目配置 | 依赖可推断的类型 |
| Python | `python` | Pyright 1.1.414 | `unsupported` |

Lezer 按单条语句或表达式匹配。每个参数列表最多一个可变占位符。`invalid_pattern` 表示模式无效，`no_results` 表示没有匹配。结构查询不启动语言服务。

语义查询从目标文件向上找当前语言的配置或 Git 工作树根目录，最远到工作区根。只分析宿主允许读取的项目源码。批量发现跳过链接、版本控制目录和 `node_modules`，并应用 `.dshignore`。显式文件可绕过忽略规则，不能绕过文件授权。

未纳入的第三方类型可能产生依赖诊断。Python 隔离副本只采用根配置中的 `typeCheckingMode` 和 `pythonVersion`，不执行项目脚本。

每次最多分析 4096 个文件、合计 32 MiB，单文件上限 2 MiB。每个文件系统最多保留 4 个分析实例，每个实例串行处理。含读取在内最多并发 4 个请求，单次限时 15 秒或更短的宿主超时。

`retry` 表示查询期间文件或权限有变化，或分页已失效。遇到 `not_ready` 可稍后重试或检查配置。失败或不可用时可缩小范围重试，或用 `grep` 和 `read` 核实源码。

## 预设配置

Web 和 Desktop 的 `standard`、`cordis`、`ptc` 预设及其继承者使用下列搜索行。SDK 的对应预设使用同一声明。`chat` 和 `minimal` 没有搜索行。独立的 `base` 搜索仍用原版。

```yaml
- id: tool-fs-search
  name: '@deepseek-ai/dsh-olumi-search'
  config:
    sampleOverCapGlobResults: false
    enabled: true
    codeIntelligence: true
    codeIdleMs: 60000
```

在预设的 `config.plugins` 内替换现有搜索行，不要追加第二行或覆盖其他配置。自定义预设若仍指向原版包，插件不会接管。

`codeIntelligence` 默认开启。设为 `false` 只保留 Olumi 文本搜索。`codeIdleMs` 指定分析实例的闲置回收时间，默认 60000 毫秒。

`enabled` 默认是 `true`。改为 `false` 后重载配置，**新会话**使用原版搜索。已有会话继续使用原配置。禁用整行会移除工具。

宿主只在原搜索插件的子作用域调整本地 ripgrep 参数。`exec.host` 仍调用原版 `execHosts`，不传本地路径或规则。远端和未声明本地执行能力的进程提供者不使用这两项增强。

## 验证

在产品仓完成 `pnpm run build:web` 后执行。预设测试加载真实组合，用内存会话执行工具，不启动浏览器或桌面窗口。远端测试使用模拟后端。性能脚本交替运行原版命令和插件命令，预热后输出七次耗时的中位数。

```sh
cd .olumi/engine
pnpm exec vitest run packages/fs/olumi-search/tests
node --import tsx/esm ../../tests/search-presets.mjs
OLUMI_SEARCH_PERF=1 node --import tsx/esm ../../tests/search-presets.mjs
node --import tsx/esm packages/fs/olumi-search/tests/search.perf.ts
```

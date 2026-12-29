import type { SyntaxNode } from '@lezer/common'
import { parser as javascript } from '@lezer/javascript'
import { parser as python } from '@lezer/python'
import type { Declaration, Span } from './protocol.ts'

const parsers = new Map([
  ['js', javascript], ['mjs', javascript], ['cjs', javascript],
  ['jsx', javascript.configure({ dialect: 'jsx' })],
  ['tsx', javascript.configure({ dialect: 'ts jsx' })],
  ...['ts', 'mts', 'cts'].map(ext => [ext, javascript.configure({ dialect: 'ts' })] as const),
  ['py', python], ['pyi', python],
])

function parserFor(path: string) {
  const parser = parsers.get(path.slice(path.lastIndexOf('.') + 1).toLowerCase())
  if (!parser) throw new RangeError('Unsupported language')
  return parser
}

function parse(path: string, text: string) {
  const parser = parserFor(path)
  // Python treats CR as a recovery token and eventually dedents long CRLF bodies.
  // Keep offsets stable; slices always come from the original source.
  return parser.parse(parser === python ? text.replace(/(?<!\\)\r(?=\n)/g, ' ') : text)
}

// Lezer and JS string indices both count UTF-16 code units.
function locations(path: string, text: string) {
  const starts = [0]
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1)
  function lineAt(offset: number) {
    let low = 0, high = starts.length
    while (low + 1 < high) {
      const mid = (low + high) >>> 1
      if (at(starts, mid) <= offset) low = mid
      else high = mid
    }
    return low
  }
  return (from: number, to: number): Span => {
    const line = lineAt(from), end = lineAt(to)
    return { path, line: line + 1, column: from - at(starts, line) + 1, endLine: end + 1, endColumn: to - at(starts, end) + 1 }
  }
}

function at<T>(items: T[], index: number): T {
  const value = items.at(index)
  if (value === undefined) throw new RangeError('Unexpected syntax index')
  return value
}

const kinds = new Map(Object.entries({
  VariableDefinition: 'variable', Property: 'property',
  ClassDefinition: 'class', FunctionDefinition: 'function', AssignStatement: 'variable',
  ClassDeclaration: 'class', MethodDeclaration: 'method', FunctionDeclaration: 'function',
  InterfaceDeclaration: 'interface', TypeAliasDeclaration: 'type', EnumDeclaration: 'enum',
  NamespaceDeclaration: 'namespace', PropertyDeclaration: 'property', MethodType: 'method', PropertyType: 'property',
}))

function bounds(node: SyntaxNode, id: SyntaxNode) {
  const parent = node.parent
  let start = parent?.name === 'ExportDeclaration' || parent?.name === 'DecoratedStatement' ? parent.from : node.from
  let end = node.to
  let head = node.from
  let value: SyntaxNode | null = null
  let cut = end
  if (node.name === 'VariableDeclaration') {
    let next = id.nextSibling
    while (next && next.name !== ',') {
      if (next.name === 'Equals') cut = next.from
      if (next.name === 'ArrowFunction' || next.name === 'FunctionExpression') value = next
      next = next.nextSibling
    }
    if (next || node.getChild(',')) {
      start = head = id.from
      end = next?.from ?? node.getChild(';')?.from ?? end
      cut = Math.min(cut, end)
    }
  } else {
    const body = node.getChild('Body')
    cut = body ? body.from + 1 : node.getChild('Block')?.from ?? node.getChild('ClassBody')?.from ??
      node.getChild('ObjectType')?.from ?? node.getChild('EnumBody')?.from ?? node.getChild('AssignOp')?.from ??
      node.getChild('Equals')?.from ?? node.getChild(':')?.from ?? end
    value = node.getChild('ArrowFunction') ?? node.getChild('FunctionExpression')
  }
  if (value) cut = value.getChild('Arrow')?.to ?? value.getChild('Block')?.from ?? cut
  return { start, end, head, cut, callable: !!value }
}

/** @param path - source path, including dialect extension.
 * @param text - complete source, with original line endings.
 * @returns named declarations in source order.
 */
export function declarations(path: string, text: string): Declaration[] {
  const tree = parse(path, text)
  const span = locations(path, text)
  const result: Declaration[] = [], stack: Declaration[] = []
  tree.iterate({ enter(ref) {
    let kind = kinds.get(ref.name)
    if (!kind) return
    const variable = ref.name === 'VariableDefinition'
    const node = variable ? ref.node.parent : ref.node
    if (!node || (variable && node.name !== 'VariableDeclaration')) return
    let id: SyntaxNode | null
    if (variable) id = ref.node
    else if (node.name === 'AssignStatement') id = node.firstChild
    else if (node.name === 'ClassDefinition' || node.name === 'FunctionDefinition') id = node.getChild('VariableName')
    else id = node.getChild('VariableDefinition') ?? node.getChild('PropertyDefinition') ??
      node.getChild('PrivatePropertyDefinition') ?? node.getChild('TypeDefinition')
    if (!id) return
    if (node.name === 'AssignStatement' && id.name !== 'VariableName') return
    const { start, head, cut, callable, end: to } = bounds(node, id)
    let end = to
    while (end > start && /\s/.test(text.charAt(end - 1))) end--
    if (callable) kind = variable ? 'function' : 'method'
    if (node.name === 'Property' && node.getChild('ParamList')) kind = 'method'
    const signature = text.slice(head, Math.min(head + 180, cut)).trim().replace(/\s+/g, ' ')
    while (stack.length && at(stack, -1).end <= start) stack.pop()
    if (node.name === 'FunctionDefinition' && stack.at(-1)?.kind === 'class') kind = 'method'
    const container = stack.at(-1)?.qualifiedName ?? ''
    const name = text.slice(id.from, id.to)
    const qualifiedName = container ? `${container}.${name}` : name
    const item = { ...span(id.from, end), kind, start, end, signature, name, qualifiedName, container, depth: stack.length }
    result.push(item)
    stack.push(item)
  } })
  return result
}

function children(node: SyntaxNode) {
  const result: SyntaxNode[] = []
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (!child.name.endsWith('Comment')) result.push(child)
  }
  return result
}

const identifier = /^(VariableName|PropertyName|VariableDefinition|PropertyDefinition|TypeName|TypeDefinition|JSXIdentifier)$/

function placeholder(node: SyntaxNode, pattern: string) {
  if (!identifier.test(node.name)) return
  const name = pattern.slice(node.from, node.to)
  return /^(?:\$|\${3})[A-Z_][A-Z0-9_]*$/.test(name) ? name : undefined
}

// Keyword arguments in Python and spreads may contain multiple sibling nodes.
function argumentsOf(parts: SyntaxNode[]) {
  const groups: SyntaxNode[][] = []
  let group: SyntaxNode[] = []
  for (const part of parts) {
    if (part.name === '(') continue
    if (part.name === ',' || part.name === ')') {
      if (group.length) groups.push(group)
      group = []
    } else group.push(part)
  }
  return groups
}

function parsePattern(path: string, pattern: string) {
  // Substitute valid Python identifiers without shifting any literal or capture offsets.
  const source = parserFor(path) === python ? pattern.replace(/\${1,3}(?=[A-Z_])/g, s => '_'.repeat(s.length)) : pattern
  const tree = parse(path, source)
  const roots = children(tree.topNode)
  if (roots.length !== 1) throw new SyntaxError('Expected one expression or statement')
  const variadic = new Set<number>()
  let depth = 0
  tree.iterate({
    enter(ref) {
      if (ref.type.isError) throw new SyntaxError(`Invalid pattern at offset ${ref.from}`)
      if (++depth > 128) throw new SyntaxError('Pattern nesting exceeds 128 levels')
      if (ref.name === 'ArgList') {
        let found = false
        for (const group of argumentsOf(children(ref.node))) {
          if (group.length !== 1 || !placeholder(at(group, 0), pattern)?.startsWith('$$$')) continue
          if (found) throw new SyntaxError('Only one variadic placeholder per argument list')
          variadic.add(at(group, 0).from)
          found = true
        }
      }
      if (identifier.test(ref.name) && pattern.startsWith('$$', ref.from) && !variadic.has(ref.from)) {
        throw new SyntaxError('Use $$$ARGS as a complete argument')
      }
    },
    leave() { depth-- },
  })
  const root = at(roots, 0)
  return root.name === 'ExpressionStatement' && root.firstChild ? root.firstChild : root
}

/** @param path - source path, including dialect extension.
 * @param text - source to parse.
 * @param pattern - single structural expression or statement.
 * @returns locations, excluding syntax recovery nodes.
 */
export function matches(path: string, text: string, pattern: string): Span[] {
  const target = parsePattern(path, pattern)
  const captures = new Map<string, string>()
  function bind(name: string, value: string) {
    if (captures.has(name)) return captures.get(name) === value
    captures.set(name, value)
    return true
  }
  function testArgs(parts: SyntaxNode[], nodes: SyntaxNode[]) {
    const wanted = argumentsOf(parts), args = argumentsOf(nodes)
    let i = 0
    for (const group of wanted) {
      const name = placeholder(at(group, 0), pattern)
      if (name?.startsWith('$$$')) {
        const count = args.length - wanted.length + 1
        if (count < 0 || !bind(name, count ? text.slice(at(at(args, i), 0).from, at(at(args, i + count - 1), -1).to) : '')) return false
        i += count
      } else {
        const arg = args[i++]
        if (!arg || group.length !== arg.length || !group.every((child, j) => test(child, at(arg, j)))) return false
      }
    }
    return i === args.length
  }
  function test(expected: SyntaxNode, actual: SyntaxNode): boolean {
    const name = placeholder(expected, pattern)
    if (name) return (actual.name === expected.name || actual.type.is('Expression')) && bind(name, text.slice(actual.from, actual.to))
    if (expected.name !== actual.name) return false
    const parts = children(expected), nodes = children(actual)
    if (expected.name === 'ArgList') return testArgs(parts, nodes)
    if (parts.length !== nodes.length) return false
    if (!parts.length || /String|RegExp/.test(expected.name)) {
      return pattern.slice(expected.from, expected.to) === text.slice(actual.from, actual.to)
    }
    return parts.every((child, i) => test(child, at(nodes, i)))
  }
  const span = locations(path, text)
  const result: Span[] = []
  const any = placeholder(target, pattern)
  const tree = parse(path, text)
  const errors: number[] = []
  tree.iterate({ enter(ref) { if (ref.type.isError) errors.push(ref.from) } })
  let error = 0
  tree.iterate({ enter(ref) {
    if (!any && ref.name !== target.name) return
    while (error < errors.length && at(errors, error) < ref.from) error++
    if (error < errors.length && at(errors, error) <= ref.to) return
    captures.clear()
    if (test(target, ref.node)) result.push(span(ref.from, ref.to))
  } })
  return result
}

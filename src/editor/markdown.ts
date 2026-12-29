import MarkdownIt from 'markdown-it'
import type { Token } from 'markdown-it'
import { getSchema } from '@tiptap/core'
import { Fragment, type Mark, type Node, type Schema, Slice } from '@tiptap/pm/model'
import { defaultMarkdownSerializer, MarkdownParser, MarkdownSerializerState as BaseState } from 'prosemirror-markdown'
import { schemaExtensions } from './extensions'

// ---------------------------------------------------------------- parsing

// html: false keeps HTML as visible text. Tables and reference definitions are
// not formatted, so they are also kept as text, exactly as written.
const md = new MarkdownIt('default', { html: false, linkify: true }).disable(['table', 'reference'])
md.linkify.set({ fuzzyLink: false, fuzzyEmail: false, fuzzyIP: false })
// Attachments and web links only; markdown-it already refuses javascript: links.

const TASK = /^\[([ xX])\](?:[ \t]+|$)/

function closingIndex(tokens: Token[], open: number) {
  for (let i = open + 1; i < tokens.length; i++) {
    if (tokens[i].level === tokens[open].level && tokens[i].nesting === -1) return i
  }
  return tokens.length - 1
}

/** Splits bullet lists into runs of plain items and checklist items. */
md.core.ruler.push('task_lists', (state) => {
  const tokens = state.tokens
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].type !== 'bullet_list_open') continue
    const end = closingIndex(tokens, i)
    const items: { open: number; close: number; task: RegExpMatchArray | null }[] = []
    for (let j = i + 1; j < end; ) {
      const close = closingIndex(tokens, j)
      const inline = tokens[j + 1]?.type === 'paragraph_open' ? tokens[j + 2] : null
      const first = inline?.children?.[0]
      // Checking the source too means an escaped "\[ ]" stays text.
      const task = first?.type === 'text' && TASK.test(inline!.content) ? inline!.content.match(TASK) : null
      items.push({ open: j, close, task })
      j = close + 1
    }
    if (!items.some((item) => item.task)) continue
    const inserts: { at: number; tokens: Token[] }[] = []
    items.forEach((item, n) => {
      const isTask = !!item.task
      if (item.task) {
        const inline = tokens[item.open + 2]
        const first = inline.children![0]
        first.content = first.content.replace(TASK, '')
        if (!first.content) inline.children!.shift()
        tokens[item.open].type = 'task_item_open'
        tokens[item.open].meta = { checked: item.task[1] !== ' ' }
        tokens[item.close].type = 'task_item_close'
      }
      if (n === 0) {
        if (isTask) tokens[i].type = 'task_list_open'
      } else if (isTask !== !!items[n - 1].task) {
        const close = new state.Token(isTask ? 'bullet_list_close' : 'task_list_close', 'ul', -1)
        const open = new state.Token(isTask ? 'task_list_open' : 'bullet_list_open', 'ul', 1)
        close.level = open.level = tokens[i].level
        open.meta = tokens[i].meta
        inserts.push({ at: item.open, tokens: [close, open] })
      }
    })
    if (items[items.length - 1].task) tokens[end].type = 'task_list_close'
    for (const insert of inserts.reverse()) tokens.splice(insert.at, 0, ...insert.tokens)
  }
})

/** Marks lists as loose, before tight paragraphs lose that information. */
md.core.ruler.before('task_lists', 'loose_lists', (state) => {
  state.tokens.forEach((token, i) => {
    if (token.type !== 'bullet_list_open' && token.type !== 'ordered_list_open') return
    const end = closingIndex(state.tokens, i)
    const loose = state.tokens
      .slice(i, end)
      .some((t) => t.type === 'paragraph_open' && t.level === token.level + 2 && !t.hidden)
    token.meta = { loose }
  })
})

/** Extra blank lines between top-level blocks become empty paragraphs. */
md.core.ruler.push('blank_lines', (state) => {
  const out: Token[] = []
  const lines = state.src.split('\n')
  let last = 0
  const pad = (from: number, to: number, spare: number) => {
    let blank = 0
    for (let n = to - 1; n >= from && !lines[n].trim(); n--) blank++
    for (let n = 0; n < Math.floor((blank - spare) / 2); n++) {
      out.push(new state.Token('paragraph_open', 'p', 1), new state.Token('paragraph_close', 'p', -1))
    }
  }
  for (const token of state.tokens) {
    if (token.level === 0 && token.map && token.nesting >= 0) {
      pad(last, token.map[0], last === 0 ? 0 : 1)
      last = token.map[1]
      while (last > token.map[0] + 1 && !lines[last - 1]?.trim()) last--
    }
    out.push(token)
  }
  state.tokens = out
})

const looseAttrs = (token: Token) => ({ loose: !!token.meta?.loose })

function createParser(schema: Schema) {
  return new MarkdownParser(schema, md, {
    blockquote: { block: 'blockquote' },
    paragraph: { block: 'paragraph' },
    heading: { block: 'heading', getAttrs: (t) => ({ level: +t.tag.slice(1) }) },
    list_item: { block: 'listItem' },
    bullet_list: { block: 'bulletList', getAttrs: looseAttrs },
    ordered_list: {
      block: 'orderedList',
      getAttrs: (t) => ({ start: +(t.attrGet('start') ?? 1), ...looseAttrs(t) }),
    },
    task_list: { block: 'taskList', getAttrs: looseAttrs },
    task_item: { block: 'taskItem', getAttrs: (t) => ({ checked: !!t.meta?.checked }) },
    code_block: { block: 'codeBlock', noCloseToken: true },
    fence: { block: 'codeBlock', getAttrs: (t) => ({ language: t.info.trim() || null }), noCloseToken: true },
    hr: { node: 'horizontalRule' },
    image: {
      node: 'image',
      getAttrs: (t) => ({ src: t.attrGet('src'), title: t.attrGet('title') || null, alt: t.content || null }),
    },
    hardbreak: { node: 'hardBreak' },
    softbreak: { node: 'hardBreak', getAttrs: () => ({ soft: true }) },
    em: { mark: 'italic' },
    strong: { mark: 'bold' },
    s: { mark: 'strike' },
    link: { mark: 'link', getAttrs: (t) => ({ href: t.attrGet('href'), title: t.attrGet('title') || null }) },
    code_inline: { mark: 'code', noCloseToken: true },
  })
}

let shared: Schema | undefined
const parsers = new WeakMap<Schema, MarkdownParser>()

export function parseMarkdown(source: string, schema?: Schema): Node {
  const target = schema ?? (shared ??= getSchema(schemaExtensions()))
  let parser = parsers.get(target)
  if (!parser) parsers.set(target, (parser = createParser(target)))
  const doc = parser.parse(source)
  return doc.childCount ? doc : target.topNodeType.createAndFill()!
}

// ------------------------------------------------------------ serializing

/** Parts of the serializer state that the library leaves out of its types. */
interface MarkdownSerializerState extends BaseState {
  out: string
  closed: Node | null
  inTightList: boolean
  inlineContext: { text: string; start: boolean } | null
  flushClose(size?: number): void
  append(text: string): void
}
interface MarkSerializer {
  open: string | ((state: State, mark: Mark, parent: Node, index: number) => string)
  close: string | ((state: State, mark: Mark, parent: Node, index: number) => string)
  mixable?: boolean
  expelEnclosingWhitespace?: boolean
  escape?: boolean
}
const TypedState = BaseState as unknown as new (
  nodes: Record<string, NodeSerializer>,
  marks: Record<string, MarkSerializer>,
  options: { hardBreakNodeName: string; strict: boolean },
) => MarkdownSerializerState

const isList = (node: Node) => /^(bulletList|orderedList|taskList)$/.test(node.type.name)
const family = (node: Node) => (node.type.name === 'orderedList' ? 'ordered' : 'bullet')

/**
 * Two lists in a row would read back as one list, so every second one uses
 * the other marker ("*" or "1)").
 */
function useAlternateMarker(parent: Node, index: number) {
  let alternate = false
  for (let i = index; i > 0; i--) {
    const previous = parent.child(i - 1)
    if (previous.type.name === 'paragraph' && !previous.childCount) continue
    if (!isList(previous) || family(previous) !== family(parent.child(index))) break
    alternate = !alternate
  }
  return alternate
}

class State extends TypedState {
  inLink = false

  /** Escapes only what would otherwise be read as formatting. */
  esc(text: string) {
    const inline = this.inlineContext
    const lineStart = !!inline && (inline.text ? inline.text.endsWith('\n') : inline.start)
    let out = text
      .replace(/\\(?=[!-/:-@[-`{-~]|$)/g, '\\\\')
      .replace(/&(?=#?\w+;)/g, '\\&')
      .replace(/`/g, '\\`')
      .replace(/~(?=~)|(?<=~)~|^~|~$/g, '\\~')
      .replace(/\*/g, (m, i) => (/\s/.test(text[i - 1] ?? 'x') && /\s/.test(text[i + 1] ?? 'x') ? m : '\\*'))
      .replace(/_/g, (m, i) => (/[\p{L}\p{N}]/u.test(text[i - 1] ?? '') && /[\p{L}\p{N}]/u.test(text[i + 1] ?? '') ? m : '\\_'))
      .replace(/\](?=\()/g, '\\]')
    if (inline?.text.endsWith(']') && out.startsWith('(')) out = `\\${out}`
    if (this.inLink) out = out.replace(/(?<!\\)[[\]]/g, '\\$&')
    if (lineStart) {
      out = out
        .replace(/^(\s*)(#{1,6}(?:\s|$)|[-+](?:\s|$)|>|[-=][-=\s]*$)/, '$1\\$2')
        .replace(/^(\s*)\*(?=\s|$)/, '$1\\*')
        .replace(/^(\s*\d{1,9})([.)])(?=\s|$)/, '$1\\$2')
        .replace(/^\[(?=[ xX]\](\s|$|\\))/, '\\[')
    }
    return out
  }
}

/** True when a link's text is its own address, and it reads back as a link when written bare. */
function isBareLink(href: string, parent: Node, index: number) {
  const node = parent.child(index)
  if (!node.isText || node.text !== href) return false
  const before = index > 0 ? parent.child(index - 1) : null
  const after = index + 1 < parent.childCount ? parent.child(index + 1) : null
  if (node.marks.length > 1) return false
  if (before && !(before.isText ? /\s$/.test(before.text!) : before.type.name === 'hardBreak')) return false
  if (after && !(after.isText ? /^\s/.test(after.text!) : after.type.name === 'hardBreak')) return false
  const match = md.linkify.match(href)
  return match?.length === 1 && match[0].index === 0 && match[0].lastIndex === href.length && md.normalizeLink(href) === href
}

const base = defaultMarkdownSerializer
const escapeTitle = (title: string) => title.replace(/["\\]/g, '\\$&').replace(/\n\s*\n/g, '\n')
const escapeUrl = (url: string) => {
  const safe = url.replace(/\s/g, encodeURIComponent)
  return /[()<>\\]/.test(safe) || !safe ? `<${safe.replace(/[<>\\]/g, '\\$&')}>` : safe
}
const target = (url: string, title: string | null) => `(${escapeUrl(url)}${title ? ` "${escapeTitle(title)}"` : ''})`

type NodeSerializer = (state: MarkdownSerializerState, node: Node, parent: Node, index: number) => void

const bullets: NodeSerializer = (state, node, parent, index) => {
  const marker = useAlternateMarker(parent, index) ? '* ' : '- '
  renderList(state, node, '  ', (i) =>
    node.type.name === 'taskList' ? `${marker}[${node.child(i).attrs.checked ? 'x' : ' '}] ` : marker,
  )
}

/**
 * Markdown has no way to write an empty paragraph inside a list item or quote,
 * so they are skipped. A checklist item keeps its first one, for "[ ]".
 */
function visibleChildren(parent: Node) {
  const kept: Node[] = []
  parent.forEach((child, _, i) => {
    const empty = child.type.name === 'paragraph' && !child.childCount
    if (!empty || (i === 0 && parent.type.name === 'taskItem')) kept.push(child)
  })
  return kept
}

function renderBlocks(state: MarkdownSerializerState, parent: Node) {
  const kept = visibleChildren(parent)
  const content = parent.copy(Fragment.from(kept))
  kept.forEach((child, i) => state.render(child, content, i))
}

/** Without a blank line, only lists that start at 1 and have a first item can follow text. */
function canFollowText(list: Node) {
  const item = list.firstChild
  const first = item && (item.type.name === 'taskItem' || visibleChildren(item)[0])
  const startsAtOne = list.type.name !== 'orderedList' || (list.attrs.start ?? 1) === 1
  return startsAtOne && !!first
}

/** Blank lines inside an item make Markdown read the whole list as loose. */
function isLoose(list: Node) {
  let loose: boolean = list.attrs.loose
  list.forEach((item) => visibleChildren(item).forEach((child, i) => {
    if (i > 0 && (!isList(child) || !canFollowText(child))) loose = true
  }))
  return loose
}

function renderList(state: MarkdownSerializerState, node: Node, indent: string, marker: (i: number) => string) {
  const wasTight = state.inTightList
  const loose = isLoose(node)
  if (state.closed && isList(state.closed)) state.flushClose(2)
  else if (wasTight) state.flushClose(1)
  state.inTightList = !loose
  node.forEach((item, _, i) => {
    if (i && !loose) state.flushClose(1)
    state.wrapBlock(indent, marker(i), item, () => renderBlocks(state, item))
  })
  state.closed = node
  state.inTightList = wasTight
}

const nodes: Record<string, NodeSerializer> = {
  paragraph(state, node) {
    state.renderInline(node)
    state.closeBlock(node)
  },
  heading(state, node) {
    state.write(`${'#'.repeat(node.attrs.level)} `)
    state.renderInline(node, false)
    state.closeBlock(node)
  },
  blockquote(state, node) {
    state.wrapBlock('> ', null, node, () => renderBlocks(state, node))
  },
  horizontalRule(state, node, parent) {
    // "- ---" would read as one rule, not as a rule inside a list item.
    state.write(parent.type.name === 'doc' ? '---' : '___')
    state.closeBlock(node)
  },
  codeBlock(state, node) {
    const longest = Math.max(2, ...(node.textContent.match(/`{3,}/g) ?? []).map((run) => run.length))
    const fence = '`'.repeat(longest + 1)
    state.write(`${fence}${node.attrs.language ?? ''}\n`)
    state.text(node.textContent, false)
    if (node.textContent) state.write('\n')
    state.write(fence)
    state.closeBlock(node)
  },
  bulletList: bullets,
  taskList: bullets,
  orderedList(state, node, parent, index) {
    const start = node.attrs.start ?? 1
    const dot = useAlternateMarker(parent, index) ? ')' : '.'
    const width = String(start + node.childCount - 1).length + 2
    renderList(state, node, ' '.repeat(width), (i) => `${start + i}${dot}`.padEnd(width))
  },
  image(state, node) {
    const alt = (node.attrs.alt ?? '').replace(/[[\]\\]/g, '\\$&').replace(/\s*\n\s*/g, ' ')
    state.write(`![${alt}]${target(node.attrs.src ?? '', node.attrs.title)}`)
  },
  hardBreak(state, node, parent, index) {
    // Breaks at the very end of a block mean nothing in Markdown.
    for (let i = index + 1; i < parent.childCount; i++) {
      if (parent.child(i).type !== node.type) {
        state.write(node.attrs.soft ? '\n' : '\\\n')
        return
      }
    }
  },
  text(state, node) {
    state.text(node.text!)
  },
}

const marks: Record<string, MarkSerializer> = {
  bold: { open: '**', close: '**', mixable: true, expelEnclosingWhitespace: true },
  italic: { open: '*', close: '*', mixable: true, expelEnclosingWhitespace: true },
  strike: { open: '~~', close: '~~', mixable: true, expelEnclosingWhitespace: true },
  link: {
    open(state, mark, parent, index) {
      if (!mark.attrs.title && isBareLink(mark.attrs.href, parent, index)) return ''
      state.inLink = true
      return '['
    },
    close(state, mark) {
      if (!state.inLink) return ''
      state.inLink = false
      return `]${target(mark.attrs.href, mark.attrs.title)}`
    },
    mixable: false,
  },
  code: base.marks.code as MarkSerializer,
}

/** Bare links are written as they are, so their text must not be escaped. */
nodes.text = (state, node, parent, index) => {
  const link = node.marks.find((mark) => mark.type.name === 'link')
  const bare = link && !link.attrs.title && isBareLink(link.attrs.href, parent, index)
  state.text(node.text!, !bare)
}

export function serializeMarkdown(content: Node | Fragment, schema?: Schema): string {
  let doc: Node
  if (content instanceof Fragment) {
    const type = (schema ?? (shared ??= getSchema(schemaExtensions()))).topNodeType
    doc = type.create(null, content)
  } else doc = content

  const state = new State(nodes, marks, { hardBreakNodeName: 'hardBreak', strict: true })
  // Each empty paragraph is written as two extra newlines.
  let empty = 0
  let started = false
  doc.forEach((node, _, i) => {
    if (node.type.name === 'paragraph' && !node.childCount) {
      empty++
      return
    }
    if (empty) {
      if (started) state.flushClose(2)
      state.append('\n\n'.repeat(empty))
      empty = 0
    }
    state.render(node, doc, i)
    started = true
  })
  // Blank lines at the very end mean nothing, and the editor adds one itself.
  return started ? state.out : ''
}

/** Markdown for a copied selection, which may be part of one line. */
export function sliceToMarkdown(slice: Slice, schema: Schema): string {
  let { content, openStart, openEnd } = slice
  // Part of one paragraph is copied without the quote or list around it.
  while (openStart > 0 && openEnd > 0 && content.childCount === 1 && !content.firstChild!.isLeaf) {
    const only = content.firstChild!
    if (only.type.spec.code) return only.textContent
    content = only.content
    openStart--
    openEnd--
  }
  if (content.firstChild?.isInline) content = Fragment.from(schema.nodes.paragraph.create(null, content))
  return serializeMarkdown(content, schema)
}

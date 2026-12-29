import { describe, expect, it } from 'vitest'
import type { Node } from '@tiptap/pm/model'
import { parseMarkdown, serializeMarkdown } from '../src/editor/markdown'

const trip = (source: string) => serializeMarkdown(parseMarkdown(source))

describe('Markdown that must come back exactly as written', () => {
  const cases: Record<string, string> = {
    headings: '# One\n\n### Three',
    marks: '**bold** *it* ~~no~~ `code` ***both*** **`bold code`**',
    'named link': '[a](https://x.y/z "t")',
    'bare link': 'see https://auto.link/a_b_c now',
    'bullet list': '- a\n- b\n  - c\n    - d\n- e',
    'loose list': '- a\n\n- b',
    'numbered list': '3. a\n4. b\n   1. c',
    'numbered past ten': '9.  a\n10. b\n    - more',
    checklist: '- [ ] a\n- [x] b\n  - [ ] c',
    'list item with code': '- a\n\n  ```js\n  x()\n  ```\n\n- b',
    quote: '> a\n> b\n>\n> c',
    code: '```ts\nconst a = "<b>" && *x*\n\n  y\n```',
    'code holding fences': '````\n```\nin\n```\n````',
    'empty code': '```\n```',
    'code with ticks': 'use `` a`b `` here',
    rule: 'a\n\n---\n\nb',
    image: 'text ![alt](/api/files/1) more',
    'soft break': 'line one\nline two',
    'hard break': 'one\\\ntwo',
    table: '| a | b |\n| --- | --- |\n| 1 | 2 |',
    html: 'press <kbd>K</kbd> now',
    'html block': '<details>hi</details>',
    footnote: 'x[^1]\n\n[^1]: note',
    'plain symbols': 'a < b && c > d, snake_case_name, 2 * 3 * 4, [x], node.js, 50%',
    'blank lines': 'a\n\n\n\nb\n\n\n\n\n\nc',
    'escaped number': '1\\. not a list',
    'escaped checkbox': '- \\[ ] not a checkbox',
    unicode: 'héllo 🎉 日本語',
    'windows path': 'C:\\Users\\me',
  }
  for (const [name, source] of Object.entries(cases)) it(name, () => expect(trip(source)).toBe(source))
})

describe('text typed literally stays text', () => {
  const typed = [
    '1. x', '1) x', '# x', '#', '- x', '+ x', '* x', '-', '---', '===', '> x', '***', '~~~', '```', '`x`', '**x**',
    '_x_', '~~x~~', '[a](b)', '![a](b)', '<div>', '&lt; &amp; &#35;', 'a\\*b', '\\', '[ ] x', '[a]: b', 'https:', 'a * b * c',
  ]
  for (const text of typed) {
    it(text, () => {
      const schema = parseMarkdown('').type.schema
      const doc = schema.node('doc', null, [
        schema.node('paragraph', null, [schema.text(text)]),
        schema.node('bulletList', null, [schema.node('listItem', null, [schema.node('paragraph', null, [schema.text(text)])])]),
      ])
      expect(parseMarkdown(serializeMarkdown(doc)).toJSON()).toEqual(doc.toJSON())
    })
  }
})

describe('neighbouring lists stay separate', () => {
  it('keeps two bullet lists and a checklist apart', () => {
    const schema = parseMarkdown('').type.schema
    const list = (type: string, item: string, text: string) =>
      schema.node(type, null, [schema.node(item, null, [schema.node('paragraph', null, [schema.text(text)])])])
    const doc = schema.node('doc', null, [
      list('bulletList', 'listItem', 'a'), list('bulletList', 'listItem', 'b'), list('taskList', 'taskItem', 'c'),
      list('orderedList', 'listItem', 'd'), list('orderedList', 'listItem', 'e'),
    ])
    expect(parseMarkdown(serializeMarkdown(doc)).toJSON()).toEqual(doc.toJSON())
  })
})

// Random notes built from awkward fragments. Saving must settle at once:
// opening and saving again may not change a single character or lose any words.
describe('random notes', () => {
  function random(seed: number) {
    return () => {
      seed = (seed + 0x6d2b79f5) | 0
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
  }
  const words = ['one', 'a*b', '_x_', '# h', '- d', '1. n', '`t`', '[l](u)', '<b>', '&amp;', '!', '~', '\\', 'é', ':', '(p)', '[ ]', '|', '*', '> q', '2)', '+']

  it('survive save and reopen', () => {
    const schema = parseMarkdown('').type.schema
    const failures: string[] = []
    for (let seed = 1; seed <= 5000; seed++) {
      const next = random(seed)
      const pick = <T,>(list: T[]) => list[Math.floor(next() * list.length)]
      const text = () => Array.from({ length: 1 + Math.floor(next() * 3) }, () => pick(words)).join(' ')
      const inline = () => {
        if (next() < 0.1) return schema.node('paragraph')
        const parts = [schema.text(text())]
        if (next() < 0.5) parts.push(schema.text(' '), schema.text(pick(words), [schema.mark(pick(['bold', 'italic', 'strike', 'code']))]))
        if (next() < 0.3) parts.push(schema.text(' '), schema.text(pick(words), [schema.mark('link', { href: pick(['https://a.b/c_d', '/x (1)', 'https://q.r/?a=1&b=2']) })]))
        if (next() < 0.3) parts.push(schema.node('hardBreak', { soft: next() < 0.5 }), schema.text(text()))
        return schema.node('paragraph', null, parts)
      }
      const block = (depth: number): Node => {
        const roll = next()
        const many = (item: string, attrs: () => object | null) =>
          Array.from({ length: 1 + Math.floor(next() * 3) }, () =>
            schema.node(item, attrs(), next() < 0.4 && depth < 3 ? [inline(), block(depth + 1)] : [inline()]))
        if (roll < 0.4 || depth > 2) return inline()
        if (roll < 0.43) return schema.node('horizontalRule')
        if (roll < 0.5) return schema.node('heading', { level: 1 + Math.floor(next() * 6) }, [schema.text(text())])
        if (roll < 0.6) return schema.node('codeBlock', null, [schema.text('a\n\n```\n  b')])
        if (roll < 0.7) return schema.node('blockquote', null, [block(depth + 1)])
        if (roll < 0.8) return schema.node('bulletList', null, many('listItem', () => null))
        if (roll < 0.9) return schema.node('taskList', null, many('taskItem', () => ({ checked: next() < 0.5 })))
        return schema.node('orderedList', { start: pick([1, 9]) }, many('listItem', () => null))
      }
      const doc = schema.node('doc', null, Array.from({ length: 1 + Math.floor(next() * 4) }, () => block(0)))
      const saved = serializeMarkdown(doc)
      const reopened = parseMarkdown(saved)
      const strip = (s: string) => s.replace(/\s+/g, '')
      if (serializeMarkdown(reopened) !== saved || strip(reopened.textContent) !== strip(doc.textContent)) {
        const again = serializeMarkdown(reopened)
        const at = [...saved].findIndex((c, n) => c !== again[n])
        failures.push(`seed ${seed} differs at ${at}: ${at < 0 ? JSON.stringify([saved, again, doc.textContent, reopened.textContent]) : JSON.stringify([saved.slice(at - 20, at + 20), again.slice(at - 20, at + 20)])}`)
      }
    }
    expect(failures.length, failures.slice(0, 6).join('\n\n######\n')).toBe(0)
  })
})

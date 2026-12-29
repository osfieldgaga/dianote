import type { Extensions } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import Code from '@tiptap/extension-code'
import HardBreak from '@tiptap/extension-hard-break'
import { BulletList, ListItem, OrderedList, TaskItem, TaskList } from '@tiptap/extension-list'
import Image from '@tiptap/extension-image'

/** Remembers whether a list was written with blank lines between its items. */
const looseAttribute = { loose: { default: false, rendered: false } }

/**
 * The document schema. Everything in it must have a Markdown form in
 * markdown.ts, because Markdown is the saved format.
 */
export function schemaExtensions(): Extensions {
  return [
    StarterKit.configure({
      underline: false, // Markdown has no underline, so it would be lost on save.
      code: false,
      hardBreak: false,
      bulletList: false,
      orderedList: false,
      listItem: false,
      link: {
        openOnClick: false,
        autolink: true,
        shouldAutoLink: (url) => /^https?:\/\//i.test(url),
      },
    }),
    // Allow bold, italic and links on inline code, as Markdown does.
    Code.extend({ excludes: '' }),
    // A soft break is a plain newline inside a Markdown paragraph.
    HardBreak.extend({
      addAttributes: () => ({ soft: { default: false, rendered: false } }),
    }),
    BulletList.extend({ addAttributes: () => looseAttribute }),
    OrderedList.extend({
      addAttributes() {
        return { ...this.parent?.(), ...looseAttribute }
      },
    }),
    // Markdown list items may begin with any block, such as code.
    ListItem.extend({ content: 'block+' }),
    TaskList.extend({ addAttributes: () => looseAttribute }),
    TaskItem.configure({ nested: true }),
    Image.configure({ inline: true }),
  ]
}

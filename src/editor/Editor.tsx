import { Extension, InputRule } from '@tiptap/core'
import Placeholder from '@tiptap/extension-placeholder'
import { Slice } from '@tiptap/pm/model'
import { Plugin } from '@tiptap/pm/state'
import { type Editor as TiptapEditor, EditorContent, useEditor } from '@tiptap/react'
import { useEffect, useImperativeHandle, useMemo, useRef, type Ref } from 'react'
import type { Item } from '../../shared/items'
import { fileUrl, isPicture, upload } from '../files'
import { getItem, markUnsaved, onBeforeSync, saveText, settle, toast } from '../store'
import { schemaExtensions } from './extensions'
import { parseMarkdown, serializeMarkdown, sliceToMarkdown } from './markdown'

export interface EditorHandle {
  focus(): void
  attach(files: File[]): void
  /** Markdown of the selection, or null when nothing is selected. */
  selectedMarkdown(): string | null
  commit(): void
}

/** Copy gives Markdown, paste reads it, and files are uploaded. */
function clipboard(addFiles: (files: File[], at?: number) => void) {
  return Extension.create({
    name: 'dianoteClipboard',
    priority: 1000,
    addInputRules() {
      return [
        new InputRule({
          find: /(?<!!)\[([^[\]]+)\]\(([^\s()]+)\)$/,
          handler: ({ state, range, match }) => {
            const doc = parseMarkdown(match[0], state.schema)
            const text = doc.firstChild?.firstChild
            if (text?.marks.length) state.tr.replaceWith(range.from, range.to, text).removeStoredMark(state.schema.marks.link)
          },
        }),
      ]
    },
    addProseMirrorPlugins() {
      const { schema } = this.editor
      return [
        new Plugin({
          props: {
            clipboardTextSerializer: (slice) => sliceToMarkdown(slice, schema),
            clipboardTextParser: (text, $context, plain) => {
              const doc = plain || $context.parent.type.spec.code ? null : parseMarkdown(text.replace(/\r\n?/g, '\n'), schema)
              // Returning nothing falls back to plain text.
              return doc ? Slice.maxOpen(doc.content) : (null as unknown as Slice)
            },
            handlePaste: (_, event) => {
              const files = [...(event.clipboardData?.files ?? [])]
              // Office apps add a picture of copied text. Prefer the text.
              if (!files.length || event.clipboardData?.getData('text/plain')) return false
              addFiles(files)
              return true
            },
            handleDrop: (view, event, _slice, moved) => {
              const files = [...(event.dataTransfer?.files ?? [])]
              if (moved || !files.length) return false
              addFiles(files, view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos)
              return true
            },
            handleClick: (_view, _pos, event) => {
              const href = (event.target as HTMLElement).closest('a')?.getAttribute('href')
              // Files download on click. Other links need Ctrl or Cmd, so their text can be edited.
              if (!href || !(href.startsWith('/api/files/') || event.ctrlKey || event.metaKey)) return false
              window.open(href, '_blank', 'noopener')
              return true
            },
          },
        }),
      ]
    },
  })
}

async function addFilesTo(editor: TiptapEditor, itemId: string, files: File[], at?: number) {
  for (const file of files) {
    // Follow the insertion point while the user keeps typing.
    let position = at ?? editor.state.selection.from
    const follow = ({ transaction }: { transaction: { mapping: { map(pos: number): number } } }) => {
      position = transaction.mapping.map(position)
    }
    editor.on('transaction', follow)
    toast(`Uploading “${file.name}”…`)
    try {
      const attachment = await upload(itemId, file)
      const picture = isPicture(attachment.file_type)
      const label = attachment.file_name.replace(/[[\]\\]/g, '\\$&')
      const markdown = `${picture ? '!' : ''}[${label}](${fileUrl(attachment)})`
      if (editor.isDestroyed) {
        // The note was closed meanwhile, so add the file at its end.
        const body = getItem(itemId)?.body ?? ''
        saveText(itemId, { body: body ? `${body}\n\n${markdown}` : markdown })
      } else {
        const inline = parseMarkdown(markdown, editor.schema).firstChild!.content
        editor.chain().insertContentAt(position, [...inline.toJSON(), { type: 'text', text: ' ' }]).run()
        at = position
      }
      toast(`Added “${attachment.file_name}”`)
    } catch (error) {
      toast((error as Error).message)
    } finally {
      editor.off('transaction', follow)
    }
  }
}

export function Editor({ item, ref, onLeaveTop }: { item: Item; ref: Ref<EditorHandle>; onLeaveTop: () => void }) {
  const id = item.id
  const editorRef = useRef<TiptapEditor | null>(null)
  /** The body as this editor last read or wrote it. */
  const known = useRef(item.body)
  /** How that body looks when written by this editor. Only a difference from it is an edit. */
  const baseline = useRef<string>(undefined)
  baseline.current ??= serializeMarkdown(parseMarkdown(item.body))
  const dirty = useRef(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)

  const commit = useMemo(() => () => {
    clearTimeout(timer.current)
    const editor = editorRef.current
    if (!editor || editor.isDestroyed || !dirty.current) return
    dirty.current = false
    const body = serializeMarkdown(editor.state.doc)
    if (body === baseline.current) return settle()
    known.current = baseline.current = body
    saveText(id, { body })
  }, [id])

  const extensions = useMemo(() => [
    ...schemaExtensions(),
    Placeholder.configure({ placeholder: 'Write something…' }),
    clipboard((files, at) => editorRef.current && void addFilesTo(editorRef.current, id, files, at)),
  ], [id])

  const editor = useEditor({
    extensions,
    immediatelyRender: true,
    shouldRerenderOnTransaction: false,
    editorProps: {
      attributes: { class: 'prose', 'aria-label': 'Body' },
      handleKeyDown: (view, event) => {
        if (event.key === 'ArrowUp' && view.state.selection.empty && view.state.selection.from <= 1) onLeaveTop()
        return false
      },
    },
    onBeforeCreate: ({ editor }) => {
      editorRef.current = editor
    },
    onCreate: ({ editor }) => {
      editorRef.current = editor
    },
    content: parseMarkdown(item.body).toJSON(),
    onUpdate: ({ transaction }) => {
      if (transaction.getMeta('remote')) return
      dirty.current = true
      markUnsaved()
      clearTimeout(timer.current)
      timer.current = setTimeout(commit, 250)
    },
    onBlur: commit,
  }, [id])
  editorRef.current = editor

  useEffect(() => onBeforeSync(commit), [commit])
  useEffect(() => commit, [commit])

  // Show text that arrived from another device or an undo.
  useEffect(() => {
    if (!editor || item.body === known.current || dirty.current) return
    known.current = item.body
    const { state, view } = editor
    const doc = parseMarkdown(item.body, state.schema)
    baseline.current = serializeMarkdown(doc)
    const start = state.doc.content.findDiffStart(doc.content)
    if (start === null) return
    // Replacing only the part that differs keeps the cursor in place.
    let { a, b } = state.doc.content.findDiffEnd(doc.content)!
    const overlap = start - Math.min(a, b)
    if (overlap > 0) (a += overlap), (b += overlap)
    view.dispatch(state.tr.replace(start, a, doc.slice(start, b)).setMeta('remote', true).setMeta('addToHistory', false))
  }, [editor, item.body])

  useImperativeHandle(ref, () => ({
    focus: () => {
      // Tiptap's own focus waits a frame, and quick typing would land in the title.
      editor?.view.focus()
      editor?.commands.setTextSelection(0)
    },
    attach: (files) => editor && void addFilesTo(editor, id, files),
    selectedMarkdown: () => {
      if (!editor || editor.state.selection.empty) return null
      return sliceToMarkdown(editor.state.selection.content(), editor.schema)
    },
    commit,
  }), [editor, id, commit])

  return <EditorContent editor={editor} className="editor" />
}

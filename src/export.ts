import { strToU8, Zip, ZipDeflate, ZipPassThrough } from 'fflate'
import { today } from '../shared/dates'
import type { Attachment, Conflict, Item, Junction, Link } from '../shared/items'

export const safeName = (name: string) =>
  name.normalize('NFC').replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+|[. ]+$/g, '').slice(0, 80).trim() || 'Untitled'

/** Decides where each item and file goes. Kept apart from the zip so it can be tested. */
export function planExport(items: Item[], attachments: Attachment[]) {
  const used = new Set<string>()
  const unique = (folder: string, name: string, extension: string) => {
    for (let n = 1; ; n++) {
      const path = `${folder}${name}${n > 1 ? ` ${n}` : ''}${extension}`
      if (used.has(path.toLowerCase())) continue
      used.add(path.toLowerCase())
      return path
    }
  }
  const folders = new Map(items.filter((i) => i.type === 'project').map((i) => [i.id, unique('', safeName(i.title), '')]))
  const files = new Map(
    attachments.map((a) => {
      const dot = a.file_name.lastIndexOf('.')
      const [name, extension] = dot > 0 ? [a.file_name.slice(0, dot), a.file_name.slice(dot)] : [a.file_name, '']
      return [a.id, unique('attachments/', safeName(name), extension.replace(/[^.\w-]/g, ''))]
    }),
  )
  const notes = items.map((item) => {
    const folder = item.type === 'project' ? folders.get(item.id)! : folders.get(item.project_id ?? '') ?? 'Inbox'
    const path = unique(`notes/${folder}/`, safeName(item.title), '.md')
    // Point pictures and files at the copies in the zip.
    const body = item.body.replace(/\/api\/files\/([\w-]+)/g, (url, id) => (files.has(id) ? `../../${encodeURI(files.get(id)!).replace(/[()]/g, (c) => (c === '(' ? '%28' : '%29'))}` : url))
    return { item, path, text: `# ${item.title || 'Untitled'}\n\n${body}\n` }
  })
  return { notes, files }
}

interface Everything {
  items: Item[]
  links: Link[]
  junctions: Junction[]
  conflicts: Conflict[]
  attachments: Attachment[]
}

export async function exportEverything({ items: allItems, links, junctions, conflicts, attachments }: Everything): Promise<Blob> {
  const items = allItems.filter((item) => !item.deleted_at)
  const joints = junctions.filter((junction) => !junction.deleted_at)
  const ends = new Set([...items, ...joints].map(({ id }) => id))
  const { notes, files } = planExport(items, attachments)
  // Blob pieces can live on disk, so a large export does not fill the memory.
  const parts: Blob[] = []
  let finish!: () => void
  let fail!: (error: Error) => void
  const finished = new Promise<void>((resolve, reject) => ((finish = resolve), (fail = reject)))
  const zip = new Zip((error, data, final) => {
    if (error) return fail(error)
    parts.push(new Blob([data as Uint8Array<ArrayBuffer>]))
    if (final) finish()
  })
  const addText = (path: string, text: string) => {
    const entry = new ZipDeflate(path)
    zip.add(entry)
    entry.push(strToU8(text), true)
  }

  for (const note of notes) addText(note.path, note.text)
  const data = {
    exported_at: new Date().toISOString(),
    items: notes.map(({ item: { body: _, ...properties }, path }) => ({ ...properties, file: path })),
    links: links.filter((link) => !link.deleted_at && ends.has(link.from_id) && ends.has(link.to_id)),
    junctions: joints,
    attachments: attachments.map((a) => ({ ...a, file: files.get(a.id) })),
    other_versions: conflicts,
  }
  addText('dianote.json', JSON.stringify(data, null, 2))
  for (const attachment of attachments) {
    const response = await fetch(`/api/files/${attachment.id}`)
    if (!response.ok) throw new Error(`Could not read “${attachment.file_name}”. Nothing was exported.`)
    const entry = new ZipPassThrough(files.get(attachment.id)!)
    zip.add(entry)
    entry.push(new Uint8Array(await response.arrayBuffer()), true)
  }
  zip.end()
  await finished
  return new Blob(parts, { type: 'application/zip' })
}

export function download(blob: Blob, name = `dianote-${today()}.zip`) {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(blob)
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000)
}

import type { Item } from '../shared/items'
import { download, exportEverything } from './export'
import { isClosed, isMilestone, pathOf, titleOf } from './items'
import { go, parseRoute } from './router'
import { api, change, flush, getGraph, getItem, getState, toast, undo } from './store'
import { ask, getUi, openPalette, togglePanel } from './ui'
import type { Attachment, ItemPatch, Junction, Link, Op } from '../shared/items'

export interface Command {
  label: string
  keys?: string
  run(): void
}

export async function exportAll() {
  toast('Preparing your export…')
  try {
    await flush()
    if (getState().save !== 'saved') throw new Error('Some changes are not saved yet. Try again when they are.')
    const { attachments } = await api<{ attachments: Attachment[] }>('/api/attachments')
    const { items, links, junctions, conflicts } = getState()
    download(await exportEverything({ items: [...items.values()], links: [...links.values()], junctions: [...junctions.values()], conflicts, attachments }))
    toast('Export downloaded')
  } catch (error) {
    toast((error as Error).message)
  }
}

export const newLink = (from_id: string, to_id: string, kind: 'then' | 'related'): Op => ({ of: 'link', id: crypto.randomUUID(), set: { from_id, to_id, kind } })

/**
 * Deletes items and junctions. When they sit in the middle of a chain, asks
 * whether to join what is on either side.
 */
export async function deleteNodes(ids: string[]): Promise<boolean> {
  const { items, junctions } = getState()
  const chosen = ids.map((id) => items.get(id)).filter((item) => item && !item.deleted_at) as Item[]
  const joints = ids.map((id) => junctions.get(id)).filter((junction) => junction && !junction.deleted_at) as Junction[]
  if (!chosen.length && !joints.length) return false

  // A project goes with everything in it, which others may be waiting on.
  const gone = new Set(chosen.filter((item) => item.type === 'project').map((item) => item.id))
  const inside = [...items.values()].filter((item) => item.project_id && gone.has(item.project_id) && !item.deleted_at)
  const jointsInside = [...junctions.values()].filter((junction) => junction.project_id && gone.has(junction.project_id) && !junction.deleted_at)

  const joins = getGraph().bridge(new Set([...ids, ...inside.map(({ id }) => id), ...jointsInside.map(({ id }) => id)]))
  let join = false
  if (joins.length) {
    const what = chosen.length + joints.length > 1 ? 'these' : chosen.length ? `“${titleOf(chosen[0])}”` : 'this junction'
    const answer = await ask({
      title: `Join the work on either side of ${what}?`,
      text: chosen.length ? 'What came before can lead straight to what came after.' : 'Its inputs can lead straight to its output.',
      options: [{ value: 'join', label: 'Delete and join' }, { value: 'apart', label: 'Delete without joining' }],
    })
    if (!answer) return false
    join = answer === 'join'
  }

  const extra = inside.length ? ` and ${inside.length} ${inside.length === 1 ? 'item' : 'items'} inside it` : ''
  const label = chosen.length + joints.length > 1 ? `Deleted ${chosen.length + joints.length} things` : chosen.length ? `Deleted “${titleOf(chosen[0])}”` : 'Deleted a junction'
  const changes: Op[] = [
    // Links to deleted items simply stop counting, so undo brings them back too.
    ...[...chosen, ...inside].map(({ id }) => ({ id, set: { deleted: true } })),
    ...[...joints, ...jointsInside].map(({ id }): Op => ({ of: 'junction', id, set: { deleted: true } })),
    ...(join ? joins.map((link) => newLink(link.from_id, link.to_id, 'then')) : []),
  ]
  return change(changes, label + extra, true)
}

export async function deleteItem(item: Item) {
  const project = item.project_id && getItem(item.project_id)
  if (!(await deleteNodes([item.id]))) return
  const route = parseRoute(location.pathname)
  if ('id' in route && route.id === item.id) go(project ? pathOf(project) : item.type === 'project' ? '/overview' : '/inbox', true)
}

/** Makes a change that would break then links, after asking. */
async function changeWithoutLinks(item: Item, links: Link[], set: ItemPatch, label: string, why: string, announce = false) {
  if (links.length) {
    const count = links.length === 1 ? 'a then link' : `${links.length} then links`
    const answer = await ask({ title: `Remove ${count}?`, text: why, options: [{ value: 'yes', label: 'Remove and continue' }] })
    if (!answer) return
  }
  change([...links.map((link): Op => ({ of: 'link', id: link.id, set: { deleted: true } })), { id: item.id, set }], label, announce)
}

export function moveToProject(item: Item, project: Item | null) {
  if ((project?.id ?? null) === item.project_id) return
  // A new graph finds its own place for the box.
  void changeWithoutLinks(item, getGraph().brokenByMove(item.id, project?.id ?? null), { project_id: project?.id ?? null, x: null, y: null }, `Moved “${titleOf(item)}” to ${project ? titleOf(project) : 'the Inbox'}`,
    project ? 'There they would make a loop with the order of your projects.' : 'Tasks in the Inbox cannot have then links.')
}

/** Adds a link, with the item named in the undo message. */
export const addLink = (from: Item, to: Item, kind: 'then' | 'related') =>
  change([newLink(from.id, to.id, kind)], `Linked “${titleOf(from)}” and “${titleOf(to)}”`)

export const removeLinks = (ids: string[]) =>
  change(ids.map((id): Op => ({ of: 'link', id, set: { deleted: true } })), ids.length === 1 ? 'Removed a link' : `Removed ${ids.length} links`, true)

export function toggleArchive(item: Item) {
  change([{ id: item.id, set: { archived: !item.archived } }], `${item.archived ? 'Restored' : 'Archived'} “${titleOf(item)}”`, true)
}

export function toggleMilestone(item: Item) {
  if (item.type !== 'task') return toast('Only tasks can be milestones.')
  change([{ id: item.id, set: { milestone: !item.milestone } }], item.milestone ? `“${titleOf(item)}” is no longer a milestone` : `Made “${titleOf(item)}” a milestone`, true)
}

export const switchType = (item: Item) =>
  void changeWithoutLinks(item, [...getGraph().linksInto(item.id), ...getGraph().linksOutOf(item.id)], { type: item.type === 'note' ? 'task' : 'note' }, `Turned “${titleOf(item)}” into a ${item.type === 'note' ? 'task' : 'note'}`,
    'Notes are never done, so they cannot have then links.', true)

export function commandsFor(item: Item | null | undefined): Command[] {
  const list: Command[] = []
  if (item && !item.deleted_at) {
    if (item.type !== 'note') {
      list.push(
        { label: 'Change status…', keys: 'S', run: () => openPalette('status', item.id) },
        { label: 'Set due date…', keys: 'D', run: () => openPalette('due', item.id) },
        { label: 'Set start date…', keys: 'Shift D', run: () => openPalette('start', item.id) },
      )
    }
    if (item.type !== 'note') {
      list.push(
        { label: 'Add what comes before…', keys: 'B', run: () => openPalette('before', item.id) },
        { label: 'Add what comes after…', keys: 'A', run: () => openPalette('after', item.id) },
      )
    }
    list.push({ label: 'Add a related item…', keys: 'R', run: () => openPalette('related', item.id) })
    if (item.type === 'task') list.push({ label: isMilestone(item) ? 'Not a milestone any more' : 'Make it a milestone', keys: 'Shift M', run: () => toggleMilestone(item) })
    if (item.type !== 'project') {
      list.push({ label: 'Move to project…', keys: 'M', run: () => openPalette('project', item.id) })
      list.push({ label: item.type === 'note' ? 'Turn into a task' : 'Turn into a note', keys: 'T', run: () => switchType(item) })
    }
    if (item.archived || (item.type === 'project' && isClosed(item))) list.push({ label: item.archived ? 'Restore from archive' : 'Archive', run: () => toggleArchive(item) })
    list.push({ label: 'Delete', keys: 'Del', run: () => void deleteItem(item) })
  }
  list.push(
    { label: 'New item…', keys: 'C', run: () => openPalette('create') },
    { label: 'Go to Inbox', keys: 'G I', run: () => go('/inbox') },
    { label: 'Go to Overview', keys: 'G O', run: () => go('/overview') },
    { label: 'Go to Next', keys: 'G N', run: () => go('/next') },
    { label: 'Go to All items', keys: 'G A', run: () => go('/all') },
    { label: getUi().sidebar ? 'Hide the sidebar' : 'Show the sidebar', keys: 'Ctrl \\', run: () => togglePanel('sidebar') },
    { label: getUi().details ? 'Hide the details of notes' : 'Show the details of notes', keys: 'Ctrl Shift \\', run: () => togglePanel('details') },
    { label: 'Undo', keys: 'Ctrl Z', run: undo },
    { label: 'Keyboard shortcuts', keys: '?', run: () => openPalette('shortcuts') },
    { label: 'Export everything', run: () => void exportAll() },
  )
  return list
}


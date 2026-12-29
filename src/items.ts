import { addDays, today } from '../shared/dates'
import type { Item, Status } from '../shared/items'
import { type GraphItem, isClosed } from '../shared/graph'
import { change, getGraph, getItem, getState, toast } from './store'
import { ask } from './ui'

export { isClosed }

export const STATUS_LABEL: Record<Status, string> = {
  todo: 'To do', doing: 'Doing', done: 'Done', skipped: 'Skipped', cancelled: 'Cancelled',
}
export const TYPE_LABEL = { note: 'Note', task: 'Task', project: 'Project' } as const

export const titleOf = (item?: Item | null) => item?.title || 'Untitled'
export const pathOf = (item: Item) => `/${item.type === 'project' ? 'project' : 'item'}/${item.id}`

export const isMilestone = (item: Item) => item.type === 'task' && item.milestone

export function urgency(item: Item): 'Overdue' | 'Due today' | null {
  if (!item.due_date || isClosed(item)) return null
  const now = today()
  return item.due_date < now ? 'Overdue' : item.due_date === now ? 'Due today' : null
}

/** Archiving a project hides what is inside it as well. */
export function isHidden(item: Item, items: Map<string, Item>) {
  return !!item.deleted_at || item.archived || !!(item.project_id && items.get(item.project_id)?.archived)
}

export function projects(items: Map<string, Item>) {
  return [...items.values()]
    .filter((item) => item.type === 'project' && !isHidden(item, items))
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
}

export function progress(project: Item, items: Map<string, Item>) {
  let done = 0
  let total = 0
  for (const item of items.values()) {
    if (item.project_id !== project.id || item.type !== 'task' || item.deleted_at) continue
    if (item.status === 'skipped' || item.status === 'cancelled') continue
    total++
    if (item.status === 'done') done++
  }
  return { done, total }
}

const GROUPS = ['doing', 'todo', 'note', 'done', 'skipped', 'cancelled'] as const
export type Group = { key: (typeof GROUPS)[number]; label: string; items: Item[] }

export function groupItems(list: Item[]): Group[] {
  return GROUPS.map((key) => ({
    key,
    label: key === 'note' ? 'Notes' : STATUS_LABEL[key],
    items: list.filter((item) => (item.type === 'note' ? 'note' : item.status) === key).sort((a, b) => {
      if (key === 'note') return b.created_at.localeCompare(a.created_at)
      if (key === 'done') return (b.completed_at ?? '').localeCompare(a.completed_at ?? '')
      return (a.due_date ?? '9').localeCompare(b.due_date ?? '9') || a.created_at.localeCompare(b.created_at)
    }),
  })).filter((group) => group.items.length)
}

export function setStatus(item: Item, status: Status) {
  if (item.type === 'note') return toast('Notes have no status. Turn it into a task first.')
  if (item.status === status) return
  const before = getGraph()
  if (!change([{ id: item.id, set: { status } }], `Marked “${titleOf(item)}” as ${STATUS_LABEL[status].toLowerCase()}`)) return
  const now = getItem(item.id)!
  if (isClosed(item) || !isClosed(now)) return
  const { items } = getState()
  const ready = getGraph().newlyReady(before).map((next) => items.get(next.id)!).filter((next) => !isHidden(next, items))
  if (ready.length) toast('Next up:', { open: ready })
  void offerToFinishProject(now)
}

/** When the last task is finished, asks about the project. It never closes by itself. */
async function offerToFinishProject(item: Item) {
  const { items } = getState()
  const project = item.type === 'task' && item.project_id ? items.get(item.project_id) : null
  if (!project || project.deleted_at || isClosed(project)) return
  const open = [...items.values()].some((i) => i.project_id === project.id && i.type === 'task' && !i.deleted_at && !isClosed(i))
  if (open) return
  const answer = await ask({
    title: `Every task in “${titleOf(project)}” is finished`,
    text: 'Do you want to mark the project as done?',
    options: [{ value: 'yes', label: 'Mark project as done' }],
  })
  if (answer) setStatus(getItem(project.id) ?? project, 'done')
}

/** Names the project of something that is not in the same project as `from`. */
export function awayNote(item: Pick<Item, 'project_id'>, from: Pick<Item, 'project_id'>) {
  return item.project_id && item.project_id !== from.project_id ? ` (${titleOf(getItem(item.project_id))})` : ''
}

/** One line saying why an item is waiting, or null. */
export function waitingFor(item: Item): string | null {
  const { items, projects } = getGraph().reasons(item)
  if (!items.length && !projects.length) return null
  const names = (list: GraphItem[]) => list.slice(0, 2).map((i) => (i.title || 'Untitled') + awayNote(i, item)).join(', ') + (list.length > 2 ? ` and ${list.length - 2} more` : '')
  return items.length ? `Blocked by ${names(items)}` : `Project blocked by ${names(projects)}`
}

const DAY = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay()

/** Ready tasks by when they are due, those that unblock the most first. Blocked ones come last. */
export function nextTasks(items: Map<string, Item>): { key: string; label: string; items: Item[] }[] {
  const graph = getGraph()
  const now = today()
  const sunday = addDays(now, (7 - DAY(now)) % 7)
  const groups: Record<string, Item[]> = { overdue: [], today: [], week: [], later: [], none: [], starts: [], blocked: [] }
  for (const item of items.values()) {
    if (item.type !== 'task' || isClosed(item) || isHidden(item, items)) continue
    const due = item.due_date
    const key = graph.isBlocked(item) ? 'blocked'
      : item.start_date && item.start_date > now ? 'starts'
      : !due ? 'none' : due < now ? 'overdue' : due === now ? 'today' : due <= sunday ? 'week' : 'later'
    groups[key].push(item)
  }
  const labels = { overdue: 'Overdue', today: 'Today', week: 'This week', later: 'Later', none: 'No date', starts: 'Starts later', blocked: 'Blocked' }
  return Object.entries(labels).map(([key, label]) => {
    const weight = new Map(groups[key].map((item) => [item.id, graph.unblocks(item.id)]))
    const date = (item: Item) => (key === 'starts' ? item.start_date! : (item.due_date ?? '9'))
    groups[key].sort((a, b) =>
      (key === 'starts' ? date(a).localeCompare(date(b)) : 0) || weight.get(b.id)! - weight.get(a.id)! ||
      date(a).localeCompare(date(b)) || a.created_at.localeCompare(b.created_at))
    return { key, label, items: groups[key] }
  }).filter((group) => group.items.length)
}
export const toggleDone = (item: Item) => setStatus(item, item.status === 'done' ? 'todo' : 'done')

export function search(items: Map<string, Item>, query: string, limit = 30): Item[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return []
  const found: { item: Item; score: number }[] = []
  for (const item of items.values()) {
    if (item.deleted_at) continue
    const title = item.title.toLowerCase()
    const body = item.body.toLowerCase()
    if (!words.every((word) => title.includes(word) || body.includes(word))) continue
    const inTitle = words.every((word) => title.includes(word))
    found.push({ item, score: (title.startsWith(words[0]) ? 4 : 0) + (inTitle ? 2 : 0) + (isHidden(item, items) ? 0 : 1) })
  }
  return found
    .sort((a, b) => b.score - a.score || b.item.updated_at.localeCompare(a.item.updated_at))
    .slice(0, limit)
    .map(({ item }) => getItem(item.id) ?? item)
}

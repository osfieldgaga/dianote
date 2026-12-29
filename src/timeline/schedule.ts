import { today } from '../../shared/dates'
import type { Graph, GraphItem } from '../../shared/graph'
import type { Item } from '../../shared/items'

/**
 * When things happen, for the timeline. Dates you set are used as they are.
 * Missing ones are estimated from the order of the work, and never saved.
 * There is no interface code in this file.
 *
 * Days are whole numbers, counted from 1970. The last day is included.
 */
export interface Span {
  start: number
  end: number
  /** True when that end of the bar is an estimate. */
  guessStart: boolean
  guessEnd: boolean
  /** The day it really runs to, when that is later than planned. */
  late: number | null
}

export const dayOf = (date: string) => Math.round(Date.parse(`${date}T00:00:00Z`) / 864e5)
export const dateOf = (day: number) => new Date(day * 864e5).toISOString().slice(0, 10)

const isSkipped = (item: Pick<Item, 'status'>) => item.status === 'skipped' || item.status === 'cancelled'
/** The latest or earliest of some days, leaving out the unknown ones. */
const pick = (choose: (...days: number[]) => number, days: (number | null | undefined)[]) => {
  const known = days.filter((day) => day != null)
  return known.length ? known.reduce((a, b) => choose(a, b)) : null
}

export class Schedule {
  private readonly items: ReadonlyMap<string, Item>
  private readonly graph: Graph
  private readonly now: number
  private readonly tasks = new Map<string, Item[]>()
  private readonly spans = new Map<string, Span | null>()
  private readonly finishes = new Map<string, number | null>()

  constructor(items: ReadonlyMap<string, Item>, graph: Graph, now = today()) {
    this.items = items
    this.graph = graph
    this.now = dayOf(now)
    for (const item of items.values()) {
      if (item.type !== 'task' || !item.project_id || item.deleted_at || item.archived) continue
      const list = this.tasks.get(item.project_id)
      if (list) list.push(item)
      else this.tasks.set(item.project_id, [item])
    }
  }

  /** Null for notes, and for work that was skipped or cancelled. */
  span(id: string): Span | null {
    const known = this.spans.get(id)
    if (known !== undefined) return known
    // Work out what comes before it first, one by one, so that a very long
    // chain does not end up as thousands of calls inside each other.
    const seen = new Set([id])
    const path = [{ id, before: this.idsBefore(id) }]
    while (path.length) {
      const at = path[path.length - 1]
      const next = at.before.pop()
      if (next === undefined) {
        path.pop()
        this.work(at.id)
      } else if (!seen.has(next) && !this.spans.has(next)) {
        seen.add(next)
        path.push({ id: next, before: this.idsBefore(next) })
      }
    }
    return this.spans.get(id) ?? null
  }

  private idsBefore = (id: string) => this.graph.neighbours(id, 'before').map((n) => n.item.id)

  private work(id: string) {
    if (this.spans.has(id)) return
    this.spans.set(id, null) // Guards against loops.
    const item = this.items.get(id)
    const span = !item || item.type === 'note' || isSkipped(item) ? null : item.type === 'project' ? this.projectSpan(item) : this.taskSpan(item)
    this.spans.set(id, span)
    // Skipped work passes on its dates, which needs the same care.
    if (item && isSkipped(item)) this.finish(item)
  }

  /** The day something is out of the way. Skipped work takes no time, but still passes on what came before it. */
  private finish({ id, status }: Pick<GraphItem, 'id' | 'status'>): number | null {
    const known = this.finishes.get(id)
    if (known !== undefined) return known
    this.finishes.set(id, null)
    const span = this.span(id)
    const finish = isSkipped({ status }) ? this.cleared(this.items.get(id)!) : span && (span.late ?? span.end)
    this.finishes.set(id, finish)
    return finish
  }

  /** The day everything before an item is finished, or null when nothing comes before it. */
  private cleared(item: Item): number | null {
    const before = (id: string) => this.graph.neighbours(id, 'before').map((n) => this.finish(n.item))
    const project = item.project_id ? this.items.get(item.project_id) : undefined
    return pick(Math.max, [
      ...before(item.id),
      ...(project ? before(project.id) : []),
      project?.start_date ? dayOf(project.start_date) - 1 : null,
    ])
  }

  private soonest = (item: Item) => (item.status === 'doing' ? this.now : Math.max(this.now, (this.cleared(item) ?? -Infinity) + 1))
  private finishedOn = (item: Item) => (item.completed_at ? dayOf(today(new Date(item.completed_at))) : this.now)

  private taskSpan(item: Item): Span {
    const from = item.start_date ? dayOf(item.start_date) : null
    const due = item.due_date ? dayOf(item.due_date) : null
    if (item.status === 'done') {
      const end = this.finishedOn(item)
      return { start: Math.min(from ?? end, end), end, guessStart: from === null, guessEnd: false, late: null }
    }
    const start = from ?? (due === null ? this.soonest(item) : Math.min(this.soonest(item), due))
    // Without a due date, work lasts one day, or until today once it has begun.
    const end = Math.max(start, due ?? (from === null ? start : this.now))
    return { start, end, guessStart: from === null, guessEnd: due === null, late: end < this.now ? this.now : null }
  }

  /** A project lasts from its first task to its last, unless it has dates of its own. */
  private projectSpan(item: Item): Span {
    const inside = (this.tasks.get(item.id) ?? []).map((task) => this.span(task.id)).filter((span) => !!span)
    const first = pick(Math.min, inside.map((span) => span.start))
    const last = pick(Math.max, inside.map((span) => span.late ?? span.end))
    if (!inside.length) return this.taskSpan(item)
    const from = item.start_date ? dayOf(item.start_date) : null
    const due = item.due_date ? dayOf(item.due_date) : null
    if (item.status === 'done') {
      const end = this.finishedOn(item)
      return { start: Math.min(from ?? first!, end), end, guessStart: from === null, guessEnd: false, late: null }
    }
    const start = from ?? Math.min(first!, due ?? Infinity)
    const end = Math.max(start, due ?? last!)
    const real = Math.max(last!, this.now)
    return { start, end, guessStart: from === null, guessEnd: due === null, late: real > end ? real : null }
  }
}

/** Puts work in the order it is meant to be done: links first, then dates. */
export function inOrder(list: Item[], graph: Graph, schedule: Schedule): Item[] {
  const listed = new Set(list.map((item) => item.id))
  const waiting = new Map(list.map((item) => [item.id, graph.neighbours(item.id, 'before').filter((n) => listed.has(n.item.id)).length]))
  const span = new Map(list.map((item) => [item.id, schedule.span(item.id)]))
  const left = [...list].sort((a, b) => {
    const [x, y] = [span.get(a.id), span.get(b.id)]
    return (x?.start ?? 0) - (y?.start ?? 0) || (x?.end ?? 0) - (y?.end ?? 0) || a.created_at.localeCompare(b.created_at)
  })
  const result: Item[] = []
  while (left.length) {
    // Should two devices have made a loop, just take the first.
    const [next] = left.splice(Math.max(0, left.findIndex((item) => !waiting.get(item.id))), 1)
    result.push(next)
    for (const { item } of graph.neighbours(next.id, 'after')) if (waiting.has(item.id)) waiting.set(item.id, waiting.get(item.id)! - 1)
  }
  return result
}


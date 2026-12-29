import type { Item, Junction, Link } from './items'

/**
 * The order of work: what is ready, what is blocked and by what, and which
 * links are allowed. Nothing here is stored, it is always worked out from the
 * links. There is no interface code in this file.
 */

export type GraphItem = Pick<Item, 'id' | 'type' | 'title' | 'status' | 'project_id' | 'deleted_at'> & Partial<Pick<Item, 'due_date'>>

export const isClosed = (item: Pick<Item, 'status'>) =>
  item.status === 'done' || item.status === 'skipped' || item.status === 'cancelled'

const nameOf = (item?: GraphItem) => item?.title || 'Untitled'

/** A project counts twice when looking for loops: when its work may start, and when all of it is finished. */
const startOf = (id: string) => `start ${id}`
const endOf = (id: string) => `end ${id}`

/** Items in two projects that are linked. Forward goes from `from` to `to`, back the other way. */
export interface ProjectLink {
  from: string
  to: string
  forward: [GraphItem, GraphItem][]
  back: [GraphItem, GraphItem][]
  related: [GraphItem, GraphItem][]
}

export class Graph {
  readonly items: ReadonlyMap<string, GraphItem>
  readonly junctions: ReadonlyMap<string, Junction>
  readonly links: Link[] = []
  private readonly out = new Map<string, Link[]>()
  private readonly in = new Map<string, Link[]>()
  private readonly beside = new Map<string, Link[]>()
  private readonly blockerCache = new Map<string, GraphItem[]>()
  private tasks?: Map<string, string[]>
  private latest?: Map<string, GraphItem | null>
  private earliest?: Map<string, GraphItem | null>

  constructor(items: ReadonlyMap<string, GraphItem>, links: Iterable<Link>, junctions: ReadonlyMap<string, Junction>) {
    this.items = items
    this.junctions = junctions
    for (const link of links) {
      if (link.deleted_at || !this.exists(link.from_id) || !this.exists(link.to_id)) continue
      if (link.kind === 'then') {
        // Two devices may disagree for a moment, for example when a task moves
        // to the Inbox. Links that make no sense are left out.
        const level = this.levelOf(link.from_id)
        if (level === null || level !== this.levelOf(link.to_id)) continue
        push(this.out, link.from_id, link)
        push(this.in, link.to_id, link)
      } else {
        push(this.beside, link.from_id, link)
        push(this.beside, link.to_id, link)
      }
      this.links.push(link)
    }
  }

  exists(id: string) {
    const node = this.items.get(id) ?? this.junctions.get(id)
    return !!node && !node.deleted_at
  }

  /** Then links join projects, or tasks of any projects. Null means none: notes, and tasks in the Inbox. */
  levelOf(id: string): 'projects' | 'tasks' | null {
    const junction = this.junctions.get(id)
    if (junction) return junction.project_id ? 'tasks' : 'projects'
    const item = this.items.get(id)
    if (item?.type === 'project') return 'projects'
    return item?.type === 'task' && item.project_id ? 'tasks' : null
  }

  linksInto = (id: string): readonly Link[] => this.in.get(id) ?? []
  linksOutOf = (id: string): readonly Link[] => this.out.get(id) ?? []
  relatedLinks = (id: string): readonly Link[] => this.beside.get(id) ?? []

  /** Items directly before or after, looking through junctions. `link` is the one that touches the item found. */
  neighbours(id: string, direction: 'before' | 'after'): { item: GraphItem; link: Link; viaJunction: boolean }[] {
    const found: { item: GraphItem; link: Link; viaJunction: boolean }[] = []
    const seen = new Set<string>([id])
    const visit = (at: string, via: boolean) => {
      for (const link of direction === 'before' ? this.linksInto(at) : this.linksOutOf(at)) {
        const next = direction === 'before' ? link.from_id : link.to_id
        if (seen.has(next)) continue
        seen.add(next)
        const item = this.items.get(next)
        if (item) found.push({ item, link, viaJunction: via })
        else visit(next, true)
      }
    }
    visit(id, false)
    return found
  }

  /** Unfinished items that come directly before this one. */
  blockers(id: string): GraphItem[] {
    let result = this.blockerCache.get(id)
    if (!result) {
      result = this.neighbours(id, 'before').map((n) => n.item).filter((item) => !isClosed(item))
      this.blockerCache.set(id, result)
    }
    return result
  }

  /** Everything holding an item back: tasks before it, and projects before its project. */
  reasons(item: GraphItem): { items: GraphItem[]; projects: GraphItem[] } {
    if (item.type === 'note' || isClosed(item)) return { items: [], projects: [] }
    return { items: this.blockers(item.id), projects: item.project_id ? this.blockers(item.project_id) : [] }
  }

  isBlocked(item: GraphItem) {
    const { items, projects } = this.reasons(item)
    return items.length > 0 || projects.length > 0
  }

  isReady = (item: GraphItem) => item.type !== 'note' && !isClosed(item) && !this.isBlocked(item)

  /** How many unfinished items are waiting on this one, directly or further along. */
  unblocks(id: string): number {
    const seen = new Set<string>([id])
    const queue = [id]
    let count = 0
    for (let at = queue.pop(); at !== undefined; at = queue.pop()) {
      for (const link of this.linksOutOf(at)) {
        if (seen.has(link.to_id)) continue
        seen.add(link.to_id)
        const item = this.items.get(link.to_id)
        if (item && !isClosed(item)) count++
        // Work after something already finished is not waiting any more.
        if (!item || !isClosed(item)) queue.push(link.to_id)
      }
    }
    return count
  }

  /**
   * An item due before something it waits on, or the other way round. Returns
   * the item it clashes with. Looks along the whole chain of unfinished work.
   */
  dateConflict(item: GraphItem): GraphItem | null {
    if (!item.due_date || item.type === 'note' || isClosed(item)) return null
    this.latest ??= new Map()
    this.earliest ??= new Map()
    const before = this.extreme(item.id, 'before', this.latest)
    if (before && before.due_date! > item.due_date) return before
    const after = this.extreme(item.id, 'after', this.earliest)
    return after && after.due_date! < item.due_date ? after : null
  }

  private extreme(id: string, direction: 'before' | 'after', cache: Map<string, GraphItem | null>): GraphItem | null {
    const known = cache.get(id)
    if (known !== undefined) return known
    cache.set(id, null) // Guards against loops.
    let best: GraphItem | null = null
    const consider = (item: GraphItem | null) => {
      if (item?.due_date && (!best || (direction === 'before' ? item.due_date > best.due_date! : item.due_date < best.due_date!))) best = item
    }
    for (const { item } of this.neighbours(id, direction)) {
      if (isClosed(item)) continue
      consider(item)
      consider(this.extreme(item.id, direction, cache))
    }
    cache.set(id, best)
    return best
  }

  /** The items in the loop that a then link would close, or null. A link being changed does not count against itself. */
  loop(from: string, to: string, ignore?: string): GraphItem[] | null {
    const isProject = (id: string) => this.items.get(id)?.type === 'project'
    const first = isProject(to) ? startOf(to) : to
    const last = isProject(from) ? endOf(from) : from
    const cameFrom = new Map<string, string | null>([[first, null]])
    const queue = [first]
    for (let i = 0; i < queue.length; i++) {
      if (queue[i] === last) {
        const path: string[] = []
        for (let at: string | null = last; at !== null; at = cameFrom.get(at)!) {
          const id = at.slice(at.indexOf(' ') + 1)
          if (path[0] !== id) path.unshift(id)
        }
        return path.flatMap((id) => this.items.get(id) ?? [])
      }
      for (const next of this.follows(queue[i], ignore)) {
        if (cameFrom.has(next)) continue
        cameFrom.set(next, queue[i])
        queue.push(next)
      }
    }
    return null
  }

  /**
   * What can only happen after this. Besides links, a project is finished after
   * its tasks, and its tasks wait for the projects before it. So when A comes
   * before B, a task in A cannot wait for one in B.
   */
  private follows(node: string, ignore?: string): string[] {
    const [when, project] = node.split(' ')
    const next = this.linksOutOf(project ?? node)
      .filter((link) => link.id !== ignore)
      .map((link) => (this.items.get(link.to_id)?.type === 'project' ? startOf(link.to_id) : link.to_id))
    if (project && when === 'start') return [endOf(project), ...this.tasksIn(project)]
    const item = this.items.get(node)
    return item?.project_id ? [...next, endOf(item.project_id)] : next
  }

  private tasksIn(project: string): string[] {
    if (!this.tasks) {
      this.tasks = new Map()
      for (const { id, type, project_id, deleted_at } of this.items.values()) {
        if (type !== 'task' || !project_id || deleted_at) continue
        const list = this.tasks.get(project_id)
        if (list) list.push(id)
        else this.tasks.set(project_id, [id])
      }
    }
    return this.tasks.get(project) ?? []
  }

  /** Why a link is not allowed, or null when it is fine. */
  refuse(link: Pick<Link, 'from_id' | 'to_id' | 'kind'> & { id?: string }): string | null {
    const { from_id: from, to_id: to, kind } = link
    if (!this.exists(from) || !this.exists(to)) return 'One end of this link no longer exists.'
    if (from === to) return 'An item cannot be linked to itself.'
    const others = this.links.filter((other) => other.id !== link.id && other.kind === kind)
    if (others.some((o) => (o.from_id === from && o.to_id === to) || (kind === 'related' && o.from_id === to && o.to_id === from))) {
      return 'These are already linked.'
    }
    const touchesJunction = this.junctions.has(from) || this.junctions.has(to)
    if (kind === 'related') return touchesJunction ? 'Junctions only take then links.' : null

    const items = [this.items.get(from), this.items.get(to)]
    if (items.some((item) => item?.type === 'note')) return 'Notes are never done, so they can only have related links.'
    const [a, b] = [this.levelOf(from), this.levelOf(to)]
    if (a === null || b === null) return 'Tasks in the Inbox cannot have then links. Move them into a project first.'
    if (a !== b) return 'Link a project to a project, or a task to a task.'
    if (this.junctions.has(from) && this.linksOutOf(from).some((other) => other.id !== link.id)) return 'A junction leads to one item only.'

    const loop = this.loop(from, to, link.id)
    if (!loop) return null
    if (!loop.length) return 'This would make a loop.'
    return `This would make a loop: ${[...loop, loop[0]].map(nameOf).join(' → ')}.`
  }

  /** The then links of a task that would not work any more in another project, or in the Inbox. */
  brokenByMove(id: string, project_id: string | null): Link[] {
    const item = this.items.get(id)
    if (!item) return []
    const moved = new Graph(new Map(this.items).set(id, { ...item, project_id }), this.links, this.junctions)
    return [...this.linksInto(id), ...this.linksOutOf(id)].filter((link) => moved.refuse(link))
  }

  /**
   * Links between the insides of two projects, one entry for each pair of
   * projects, whichever way they go.
   */
  projectLinks(): ProjectLink[] {
    const found = new Map<string, ProjectLink>()
    const home = (item: GraphItem) => (item.type === 'project' ? item.id : item.project_id)
    const add = (a: GraphItem, b: GraphItem, kind: 'then' | 'related') => {
      const [from, to] = [home(a), home(b)]
      if (!from || !to || from === to || (a.type === 'project' && b.type === 'project')) return
      const reverse = found.get(`${to} ${from}`)
      const entry = reverse ?? found.get(`${from} ${to}`) ?? { from, to, forward: [], back: [], related: [] }
      if (!reverse) found.set(`${from} ${to}`, entry)
      if (kind === 'related') entry.related.push([a, b])
      else entry[reverse ? 'back' : 'forward'].push([a, b])
    }
    for (const id of this.in.keys()) {
      const item = this.items.get(id)
      if (item?.type === 'task') for (const before of this.neighbours(id, 'before')) add(before.item, item, 'then')
    }
    for (const link of this.links) if (link.kind === 'related') add(this.items.get(link.from_id)!, this.items.get(link.to_id)!, 'related')
    return [...found.values()]
  }

  /** Items that became ready between two moments, for the “Next up” message. */
  newlyReady(before: Graph): GraphItem[] {
    const ready: GraphItem[] = []
    for (const id of this.in.keys()) {
      const item = this.items.get(id)
      if (!item || !this.isReady(item) || !before.blockers(id).length) continue
      ready.push(item)
    }
    return ready
  }

  /**
   * New then links that join the work on either side of nodes about to be
   * removed. Junctions keep their single output.
   */
  bridge(removed: ReadonlySet<string>): { from_id: string; to_id: string }[] {
    const sources = new Map<string, Set<string>>()
    for (const id of removed) {
      for (const link of this.linksInto(id)) {
        if (removed.has(link.from_id)) continue
        const targets = sources.get(link.from_id) ?? new Set()
        sources.set(link.from_id, targets)
        const seen = new Set<string>()
        const walk = (at: string) => {
          if (seen.has(at)) return
          seen.add(at)
          for (const next of this.linksOutOf(at)) removed.has(next.to_id) ? walk(next.to_id) : targets.add(next.to_id)
        }
        walk(id)
      }
    }
    const found = new Map<string, { from_id: string; to_id: string }>()
    const add = (from_id: string, to_id: string) => {
      const linked = this.linksOutOf(from_id).some((link) => link.to_id === to_id)
      if (from_id !== to_id && !linked) found.set(`${from_id} ${to_id}`, { from_id, to_id })
    }
    const inputs = (id: string, seen = new Set<string>()): string[] => {
      if (!this.junctions.has(id)) return [id]
      if (seen.has(id)) return []
      seen.add(id)
      return this.linksInto(id).filter((link) => !removed.has(link.from_id)).flatMap((link) => inputs(link.from_id, seen))
    }
    for (const [from, targets] of sources) {
      const list = [...targets]
      if (this.junctions.has(from) && list.length > 1) for (const input of inputs(from)) list.forEach((to) => add(input, to))
      else list.forEach((to) => add(from, to))
    }
    return [...found.values()]
  }
}

function push(map: Map<string, Link[]>, key: string, link: Link) {
  const list = map.get(key)
  if (list) list.push(link)
  else map.set(key, [link])
}

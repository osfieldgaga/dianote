import { describe, expect, it } from 'vitest'
import { Graph, type GraphItem } from '../shared/graph'
import type { Junction, Link, Status } from '../shared/items'

type Extra = Partial<GraphItem>
/** Builds a graph from "a>b" (then) and "a-b" (related). Names starting with J are junctions. */
function make(ids: string, links: string, extra: Record<string, Extra> = {}, closed: Record<string, Status> = {}, junctionProject: string | null = 'p') {
  const names = ids.split(' ')
  const items = new Map<string, GraphItem>([['p', { id: 'p', type: 'project', title: 'P', status: 'todo', project_id: null, deleted_at: null }]])
  const junctions = new Map<string, Junction>()
  for (const id of names) {
    if (id.startsWith('J')) junctions.set(id, { id, project_id: junctionProject, x: 0, y: 0, created_at: '', deleted_at: null, seq: 0 })
    else items.set(id, { id, type: 'task', title: id.toUpperCase(), status: closed[id] ?? 'todo', project_id: 'p', deleted_at: null, ...extra[id] })
  }
  const all = links.split(' ').filter(Boolean).map((text, i): Link => {
    const [, from_id, sign, to_id] = /^(\w+)([>-])(\w+)$/.exec(text)!
    return { id: `l${i}`, from_id, to_id, kind: sign === '>' ? 'then' : 'related', created_at: '', deleted_at: null, seq: 0 }
  })
  return new Graph(items, all, junctions)
}
const ready = (graph: Graph) => [...graph.items.values()].filter((i) => i.type === 'task' && graph.isReady(i)).map((i) => i.id).join(' ')
const blockers = (graph: Graph, id: string) => graph.blockers(id).map((i) => i.id).sort().join(' ')
const then = (graph: Graph, from_id: string, to_id: string) => graph.refuse({ from_id, to_id, kind: 'then' })
const related = (graph: Graph, from_id: string, to_id: string) => graph.refuse({ from_id, to_id, kind: 'related' })

describe('the worked example in the spec', () => {
  // Once with plain arrows and once with junctions, which must mean the same.
  for (const [name, ids, links] of [
    ['with arrows', 't1 t2 t3 t4 t5', 't1>t3 t2>t3 t3>t5 t4>t5'],
    ['with junctions', 't1 t2 t3 t4 t5 J1 J2', 't1>J1 t2>J1 J1>t3 t3>J2 t4>J2 J2>t5'],
  ]) {
    it.each([
      ['', 't1 t2 t4', { t3: 't1 t2', t5: 't3 t4' }],
      ['t1', 't2 t4', { t3: 't2', t5: 't3 t4' }],
      ['t1 t2', 't3 t4', { t5: 't3 t4' }],
      ['t1 t2 t3', 't4', { t5: 't4' }],
      ['t1 t2 t4', 't3', { t5: 't3' }],
      ['t1 t2 t3 t4', 't5', {}],
    ])(`${name}, done: "%s"`, (done, expected, blocked) => {
      // Skipped and cancelled count as done, so mix them in.
      const states: Status[] = ['done', 'skipped', 'cancelled']
      const closed = Object.fromEntries(done.split(' ').filter(Boolean).map((id, i) => [id, states[i % 3]]))
      const graph = make(ids, links, {}, closed)
      expect(ready(graph)).toBe(expected)
      for (const [id, by] of Object.entries(blocked)) expect(blockers(graph, id)).toBe(by)
    })
  }
})

describe('ready and blocked', () => {
  it('waits for doing, and blocks again after reopening', () => {
    expect(ready(make('a b', 'a>b', {}, { a: 'doing' }))).toBe('a')
    expect(ready(make('a b c', 'a>b b>c', {}, { b: 'done' }))).toBe('a c')
  })
  it('names tasks behind chained junctions, never the junction', () => {
    const graph = make('a b c d J1 J2', 'a>J1 b>J1 J1>J2 c>J2 J2>d', {}, { b: 'done' })
    expect(blockers(graph, 'd')).toBe('a c')
  })
  it('blocks tasks in a blocked project, with the project as the reason', () => {
    const graph = make('q a b', 'p>q a>b', { q: { type: 'project', project_id: null }, a: { project_id: 'q' }, b: { project_id: 'q' } })
    const a = graph.items.get('a')!
    expect(graph.isReady(a)).toBe(false)
    expect(graph.reasons(a).projects.map((p) => p.id)).toEqual(['p'])
  })
  it('ignores deleted items and tasks in the Inbox', () => {
    expect(ready(make('a b', 'a>b', { a: { deleted_at: 'x' } }))).toContain('b')
    expect(ready(make('a b', 'a>b', { a: { project_id: null } }))).toBe('a b')
  })
  it('counts everything waiting, once', () => {
    const graph = make('a b c d', 'a>b a>c b>d c>d')
    expect(graph.unblocks('a')).toBe(3)
    expect(graph.unblocks('d')).toBe(0)
  })
  it('finds what a finished task made ready', () => {
    const links = 'a>c b>c a>d'
    const before = make('a b c d', links)
    expect(make('a b c d', links, {}, { a: 'done' }).newlyReady(before).map((i) => i.id)).toEqual(['d'])
    // Not when the whole project is still waiting.
    const inQ = { q: { type: 'project', project_id: null }, a: { project_id: 'q' }, b: { project_id: 'q' } } as Record<string, Extra>
    expect(make('q a b', 'p>q a>b', inQ, { a: 'done' }).newlyReady(make('q a b', 'p>q a>b', inQ))).toEqual([])
  })
  it('does not hang on a loop made by two devices', () => {
    const graph = make('a b J1', 'a>J1 J1>b b>a', { a: { due_date: '2027-01-02' }, b: { due_date: '2027-01-01' } })
    expect(ready(graph)).toBe('')
    expect(graph.unblocks('a')).toBe(1)
    graph.dateConflict(graph.items.get('a')!)
  })
})

describe('links that are refused', () => {
  const graph = make('a b c n J1 other', 'a>b b>J1 J1>c a-n', { n: { type: 'note', status: null }, other: { project_id: 'q' } })
  it('loops, naming the items, also through junctions', () => {
    expect(then(graph, 'c', 'a')).toBe('This would make a loop: A → B → C → A.')
    expect(then(graph, 'b', 'a')).toBe('This would make a loop: A → B → A.')
    expect(then(graph, 'a', 'c')).toBeNull()
  })
  it('but not when a link is only reversed', () => {
    const pair = make('a b', 'a>b')
    expect(pair.refuse({ id: 'l0', from_id: 'b', to_id: 'a', kind: 'then' })).toBeNull()
  })
  it('notes, other levels, the Inbox and repeats', () => {
    expect(then(graph, 'n', 'a')).toMatch(/Notes/)
    expect(then(graph, 'a', 'other')).toBeNull()
    expect(then(graph, 'p', 'a')).toMatch(/project to a project/)
    expect(then(make('a b', '', { a: { project_id: null } }), 'a', 'b')).toMatch(/Inbox/)
    expect(then(graph, 'a', 'b')).toMatch(/already/)
    expect(related(graph, 'n', 'a')).toMatch(/already/)
    expect(related(graph, 'a', 'other')).toBeNull()
    expect(related(graph, 'a', 'b')).toBeNull()
    expect(then(graph, 'a', 'a')).toBeTruthy()
  })
  it('a second way out of a junction, and related links to one', () => {
    expect(then(make('a b J1', 'J1>a'), 'J1', 'b')).toMatch(/one item only/)
    expect(related(graph, 'a', 'J1')).toMatch(/then links/)
  })
})

describe('date conflicts', () => {
  it('shows on both items, along the chain, until the work is finished', () => {
    const dates = { a: { due_date: '2027-01-10' }, c: { due_date: '2027-01-05' } }
    const graph = make('a b c J1', 'a>J1 J1>b b>c', dates)
    const clash = (g: Graph, id: string) => g.dateConflict(g.items.get(id)!)?.id
    expect(clash(graph, 'a')).toBe('c')
    expect(clash(graph, 'c')).toBe('a')
    expect(clash(graph, 'b')).toBeUndefined()
    expect(clash(make('a b c', 'a>b b>c', dates, { a: 'done' }), 'c')).toBeUndefined()
    expect(clash(make('a c', 'a>c', { a: dates.c, c: dates.a }), 'a')).toBeUndefined()
  })
})

describe('joining both sides of something removed', () => {
  const bridge = (graph: Graph, ...ids: string[]) => graph.bridge(new Set(ids)).map((l) => `${l.from_id}>${l.to_id}`).sort().join(' ')
  it('joins tasks, junctions and several at once', () => {
    expect(bridge(make('a b c', 'a>b b>c'), 'b')).toBe('a>c')
    expect(bridge(make('a b c d', 'a>c b>c c>d'), 'c')).toBe('a>d b>d')
    expect(bridge(make('a b c J1', 'a>J1 b>J1 J1>c'), 'J1')).toBe('a>c b>c')
    expect(bridge(make('a b c d', 'a>b b>c c>d'), 'b', 'c')).toBe('a>d')
    expect(bridge(make('a b', 'a>b'), 'b')).toBe('')
    expect(bridge(make('a b c', 'a>b b>c a>c'), 'b')).toBe('')
  })
  it('never gives a junction two ways out', () => {
    expect(bridge(make('a b t x y J1', 'a>J1 b>J1 J1>t t>x t>y'), 't')).toBe('a>x a>y b>x b>y')
    expect(bridge(make('a b t x J1', 'a>J1 b>J1 J1>t t>x'), 't')).toBe('J1>x')
  })
})

describe('tasks of different projects', () => {
  // Project P holds a and b, project Q holds x and y.
  const inQ = { q: { type: 'project', project_id: null }, x: { project_id: 'q' }, y: { project_id: 'q' } } as Record<string, Extra>
  it('block each other, also through a junction', () => {
    expect(blockers(make('q a b x y', 'a>x', inQ), 'x')).toBe('a')
    expect(ready(make('q a b x y', 'a>x', inQ, { a: 'done' }))).toBe('b x y')
    expect(blockers(make('q a b x y J1', 'a>J1 y>J1 J1>x', inQ), 'x')).toBe('a y')
  })
  it('cannot loop, however many projects are involved', () => {
    expect(then(make('q a b x y', 'a>x x>b', inQ), 'b', 'a')).toBe('This would make a loop: A → X → B → A.')
  })
  it('cannot go against the order of the projects', () => {
    const ordered = make('q a b x y', 'p>q', inQ)
    expect(then(ordered, 'x', 'a')).toBe('This would make a loop: A → P → Q → X → A.')
    expect(then(ordered, 'a', 'x')).toBeNull()
    expect(then(make('q a b x y', 'x>a', inQ), 'p', 'q')).toMatch(/loop/)
    expect(then(make('q a b x y', 'x>a', inQ), 'q', 'p')).toBeNull()
    // Without an order between the projects, both directions are fine.
    expect(then(make('q a b x y', 'a>x', inQ), 'y', 'b')).toBeNull()
    // Also through a junction between projects.
    expect(then(make('q a x J1', 'p>J1 J1>q', inQ, {}, null), 'x', 'a')).toMatch(/loop/)
  })
  it('stay linked when moved, unless that makes a loop', () => {
    const moved = (graph: Graph, id: string, to: string | null) => graph.brokenByMove(id, to).map((l) => `${l.from_id}>${l.to_id}`)
    expect(moved(make('q a b x y', 'a>b', inQ), 'b', 'q')).toEqual([])
    expect(moved(make('q a b x y', 'a>b', inQ), 'b', null)).toEqual(['a>b'])
    expect(moved(make('q a b x y', 'p>q a>b', inQ), 'b', 'q')).toEqual([])
    expect(moved(make('q a b x y', 'p>q a>b', inQ), 'a', 'q')).toEqual(['a>b'])
  })
  it('join their projects, whichever way the links go', () => {
    const summary = (graph: Graph) => graph.projectLinks().map((l) => [l.from, l.to, l.forward.length, l.back.length, l.related.length])
    expect(summary(make('q a b x y', 'a>b a>x b>x y>b a-y', inQ))).toEqual([['q', 'p', 1, 2, 1]])
    expect(summary(make('q a b x J1', 'a>J1 b>J1 J1>x', inQ))).toEqual([['p', 'q', 2, 0, 0]])
    // Links inside a project, between projects themselves, or in the Inbox do not count.
    expect(summary(make('q a b x', 'p>q p-q a>b a-b p-a', { ...inQ, x: { project_id: null } }))).toEqual([])
  })
})

import type { Junction, Op } from '../../shared/items'
import { newLink } from '../actions'
import { change, getGraph, getItem, getState, toast } from '../store'

export const JUNCTION_SIZE = 22

const removeLink = (id: string): Op => ({ of: 'link', id, set: { deleted: true } })
const isNote = (id: string) => getItem(id)?.type === 'note'

/** Links two boxes. Notes only take related links, so that is what they get. */
export function connect(from: string, to: string) {
  const kind = isNote(from) || isNote(to) ? 'related' : 'then'
  change([newLink(from, to, kind)], kind === 'then' ? 'Added a then link' : 'Added a related link')
}

/** Drops a new then link from `from` onto an existing one, merging both in a junction. */
export function mergeInto(from: string, linkId: string, at: { x: number; y: number }, projectId: string | null) {
  const { links, junctions } = getState()
  const link = links.get(linkId)
  if (!link || link.from_id === from) return
  if (link.kind !== 'then') return toast('Drop it on a then link to make a junction.')
  // One end may already be a junction, which can simply take one more input.
  const existing = junctions.has(link.to_id) ? link.to_id : junctions.has(link.from_id) ? link.from_id : null
  if (existing) return connect(from, existing)
  const id = crypto.randomUUID()
  // A straight arrow that already leads there would say the same thing twice.
  const straight = getGraph().linksOutOf(from).filter((other) => other.to_id === link.to_id)
  change(
    [
      { of: 'junction', id, set: { project_id: projectId, x: Math.round(at.x - JUNCTION_SIZE / 2), y: Math.round(at.y - JUNCTION_SIZE / 2) } },
      removeLink(link.id),
      ...straight.map((other) => removeLink(other.id)),
      newLink(link.from_id, id, 'then'),
      newLink(from, id, 'then'),
      newLink(id, link.to_id, 'then'),
    ],
    'Merged links in a junction',
  )
}

export function addJunction(at: { x: number; y: number }, projectId: string | null) {
  change([{ of: 'junction', id: crypto.randomUUID(), set: { project_id: projectId, x: Math.round(at.x), y: Math.round(at.y) } }], 'Added a junction')
}

/** Creates an item on the graph, linked to the box it was dragged from. */
export function createAt(type: 'note' | 'task' | 'project', title: string, at: { x: number; y: number }, projectId: string | null, from: string | null) {
  const id = crypto.randomUUID()
  const changes: Op[] = [{ id, set: { type, title, project_id: projectId, x: Math.round(at.x), y: Math.round(at.y) } }]
  if (from) changes.push(newLink(from, id, type === 'note' || isNote(from) ? 'related' : 'then'))
  change(changes, `Created “${title}”`)
}

export function setKind(linkId: string, kind: 'then' | 'related') {
  const link = getState().links.get(linkId)
  // Both ends are named, so undo restores the direction as well.
  if (link) change([{ of: 'link', id: link.id, set: { kind, from_id: link.from_id, to_id: link.to_id } }], kind === 'then' ? 'Changed to a then link' : 'Changed to a related link')
}

export function reverse(linkId: string) {
  const link = getState().links.get(linkId)
  if (link) change([{ of: 'link', id: link.id, set: { kind: link.kind, from_id: link.to_id, to_id: link.from_id } }], 'Reversed a link')
}

export const moveOps = (moves: { id: string; x: number; y: number }[], junctions: Map<string, Junction>): Op[] =>
  moves.map(({ id, x, y }) => ({ of: junctions.has(id) ? 'junction' : 'item', id, set: { x: Math.round(x), y: Math.round(y) } }) as Op)

import dagre from '@dagrejs/dagre'

/** Where boxes go. Positions are the top left corner. No interface code here. */

export interface Box {
  id: string
  width: number
  height: number
  x: number | null
  y: number | null
}
export interface Arrow {
  from: string
  to: string
  kind: 'then' | 'related'
}
export type Placed = Map<string, { x: number; y: number }>

const GAP_X = 40
const GAP_Y = 60
const GRID = 20
const snap = (value: number) => Math.round(value / GRID) * GRID

/** Arranges everything from top to bottom, first items at the top. Loose boxes go in rows below. */
export function tidy(boxes: Box[], arrows: Arrow[]): Placed {
  const known = new Set(boxes.map((box) => box.id))
  const useful = arrows.filter((arrow) => known.has(arrow.from) && known.has(arrow.to))
  const linked = new Set(useful.flatMap((arrow) => [arrow.from, arrow.to]))
  const graph = new dagre.graphlib.Graph()
  graph.setGraph({ rankdir: 'TB', nodesep: GAP_X, ranksep: GAP_Y })
  graph.setDefaultEdgeLabel(() => ({}))
  for (const box of boxes) if (linked.has(box.id)) graph.setNode(box.id, { width: box.width, height: box.height })
  // Then links decide the order. Related ones only keep boxes near each other.
  for (const arrow of useful) if (arrow.kind === 'then') graph.setEdge(arrow.from, arrow.to, { weight: 3 })
  for (const arrow of useful) {
    if (arrow.kind === 'related' && !graph.hasEdge(arrow.from, arrow.to) && !graph.hasEdge(arrow.to, arrow.from)) graph.setEdge(arrow.from, arrow.to, { weight: 1 })
  }
  dagre.layout(graph)

  const placed: Placed = new Map()
  let bottom = 0
  let right = 0
  for (const box of boxes) {
    if (!linked.has(box.id)) continue
    const node = graph.node(box.id) as { x: number; y: number }
    placed.set(box.id, { x: Math.round(node.x - box.width / 2), y: Math.round(node.y - box.height / 2) })
    bottom = Math.max(bottom, node.y + box.height / 2)
    right = Math.max(right, node.x + box.width / 2)
  }
  const rowWidth = Math.max(right, 4 * 240)
  let x = 0
  let y = linked.size ? snap(bottom + GAP_Y) : 0
  let rowHeight = 0
  for (const box of boxes) {
    if (linked.has(box.id)) continue
    if (x > 0 && x + box.width > rowWidth) {
      x = 0
      y += rowHeight + GAP_X
      rowHeight = 0
    }
    placed.set(box.id, { x, y })
    x += box.width + GAP_X
    rowHeight = Math.max(rowHeight, box.height)
  }
  return placed
}

/** Finds places for boxes that have none, without moving any that do. */
export function placeNew(boxes: Box[], arrows: Arrow[]): Placed {
  const missing = boxes.filter((box) => box.x === null || box.y === null)
  if (!missing.length) return new Map()
  if (missing.length === boxes.length) return tidy(boxes, arrows)

  const taken = boxes.filter((box) => box.x !== null && box.y !== null).map((box) => ({ ...box, x: box.x!, y: box.y! }))
  const placed: Placed = new Map()
  const free = (x: number, y: number, box: Box) =>
    taken.every((t) => x + box.width + GRID <= t.x || t.x + t.width + GRID <= x || y + box.height + GRID <= t.y || t.y + t.height + GRID <= y)
  const left = Math.min(...taken.map((t) => t.x))
  const bottom = Math.max(...taken.map((t) => t.y + t.height))

  for (const box of missing) {
    const at = (id: string) => taken.find((t) => t.id === id)
    const before = arrows.filter((a) => a.to === box.id).map((a) => at(a.from)).find(Boolean)
    const after = arrows.filter((a) => a.from === box.id).map((a) => at(a.to)).find(Boolean)
    let x = left
    let y = bottom + GAP_Y
    if (before) [x, y] = [before.x + (before.width - box.width) / 2, before.y + before.height + GAP_Y]
    else if (after) [x, y] = [after.x + (after.width - box.width) / 2, after.y - box.height - GAP_Y]
    // Step to the right until there is room, then try the next row.
    const start = x
    for (let step = 0; !free(x, y, box); step++) {
      x += box.width + GAP_X
      if (step % 6 === 5) [x, y] = [start, y + (after && !before ? -1 : 1) * (box.height + GAP_X)]
    }
    placed.set(box.id, { x: Math.round(x), y: Math.round(y) })
    taken.push({ ...box, x, y })
  }
  return placed
}

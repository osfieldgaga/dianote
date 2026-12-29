import {
  Background, BaseEdge, ConnectionMode, Controls, type Edge, type EdgeProps, getSmoothStepPath, Handle, MarkerType,
  type Node, type NodeProps, Position, ReactFlow, ReactFlowProvider, useInternalNode, useReactFlow, type Viewport,
} from '@xyflow/react'
import { createContext, memo, type MouseEvent, use, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Item, Link } from '../../shared/items'
import { deleteNodes, removeLinks } from '../actions'
import { Icon, ItemIcon, TypeIcon } from '../icons'
import { awayNote, isClosed, isHidden, isMilestone, progress, STATUS_LABEL, titleOf, urgency } from '../items'
import { formatDate } from '../../shared/dates'
import { go } from '../router'
import { change, getState, saveQuietly, toast, useGraph, useStore } from '../store'
import { getUi, setActive } from '../ui'
import { ExportButton } from '../views/ExportButton'
import { Link as PageLink } from '../views/Sidebar'
import { addJunction, connect, createAt, JUNCTION_SIZE, mergeInto, moveOps, reverse, setKind } from './actions'
import { type Arrow, type Box, placeNew, tidy } from './layout'

const WIDTH = 210
const HEIGHT = 66

type NewType = 'note' | 'task' | 'project'
interface Draft {
  x: number
  y: number
  from: string | null
  type: NewType
}
/** An arrow to or from another project. One link may show as several, when it leads to a junction there. */
interface Cross {
  id: string
  link: Link
  from: string
  to: string
}
const linkOf = (edgeId: string) => edgeId.split(' ')[0]
type ItemNodeData = { item: Item; blockedBy: number; reason: string; clash: string; done: number; total: number; away: string }
type Box$ = Node<ItemNodeData, 'item'> | Node<Record<string, never>, 'junction'> | Node<{ draft: Draft }, 'draft'>

const DraftContext = createContext<{ finish(title: string | null): void; setType(type: NewType): void }>(null!)

// ------------------------------------------------------------------ boxes

/** Arrows can be pulled from any edge of a box. Direction is where the drag began. */
const Handles = () =>
  [Position.Top, Position.Right, Position.Bottom, Position.Left].map((side) => <Handle key={side} id={side} type="source" position={side} />)

const ItemNode = memo(function ItemNode({ data, selected }: NodeProps<Node<ItemNodeData, 'item'>>) {
  const { item, blockedBy, reason, clash, done, total, away } = data
  const urgent = urgency(item)
  const state = item.type === 'note' ? 'Note' : isClosed(item) || item.status === 'doing' ? STATUS_LABEL[item.status!] : blockedBy ? `Blocked by ${blockedBy}` : reason ? 'Project blocked' : 'Ready'
  const look = item.type === 'note' ? 'note' : item.status
  return (
    <div className={`box box-${look} ${reason ? 'box-blocked' : ''} ${away ? 'box-away' : ''} ${isMilestone(item) ? 'box-milestone' : ''} ${selected ? 'box-selected' : ''}`} title={[isMilestone(item) && 'Milestone', away && `In ${away}`, reason].filter(Boolean).join('. ') || undefined}>
      <div className="box-title"><ItemIcon item={item.type === 'project' ? { ...item, type: 'task' } : item} /><span>{titleOf(item)}</span></div>
      <div className="box-info">
        {away && <span className="box-project"><Icon name="project" /> {away}</span>}
        <span className={state === 'Ready' ? 'box-ready' : ''}>{state}{reason && item.status === 'doing' && ' · blocked'}</span>
        {item.type === 'project' && total > 0 && <span>{done} of {total} done</span>}
        {clash && !away && <span className="due-today" title={clash}><Icon name="warn" /> Dates</span>}
        {item.due_date && !away && <span className={urgent === 'Overdue' ? 'overdue' : urgent ? 'due-today' : ''}>{urgent === 'Overdue' ? 'Overdue' : urgent ?? formatDate(item.due_date)}</span>}
      </div>
      <Handles />
    </div>
  )
})

const JunctionNode = memo(function JunctionNode({ selected }: NodeProps) {
  return <div className={`junction ${selected ? 'box-selected' : ''}`} title="Junction: everything leading in has to be done first"><Handles /></div>
})

function DraftNode({ data }: NodeProps<Node<{ draft: Draft }, 'draft'>>) {
  const { finish, setType } = use(DraftContext)
  const { type } = data.draft
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    // A new box is hidden until it has been measured, so keep trying for a moment.
    let tries = 0
    let frame = 0
    const focus = () => {
      input.current?.focus()
      if (document.activeElement !== input.current && tries++ < 30) frame = requestAnimationFrame(focus)
    }
    focus()
    return () => cancelAnimationFrame(frame)
  }, [])
  const other = type === 'note' ? 'task' : 'note'
  return (
    <div className="box box-draft nodrag nopan">
      {type === 'project' ? <TypeIcon type="project" /> : (
        <button className="tick" onMouseDown={(event) => event.preventDefault()} onClick={() => setType(other)} title={`New ${type}. Click for a ${other}.`} aria-label={`New ${type}. Switch to ${other}.`}><TypeIcon type={type} /></button>
      )}
      <input
        ref={input} placeholder={`New ${type}`} aria-label={`New ${type}`} maxLength={1000}
        onBlur={(event) => finish(event.target.value.trim() || null)}
        onKeyDown={(event) => {
          event.stopPropagation()
          if (event.nativeEvent.isComposing) return
          if (event.key === 'Enter') finish(event.currentTarget.value.trim() || null)
          if (event.key === 'Escape') finish(null)
        }}
      />
      <Handle type="source" position={Position.Top} isConnectable={false} />
    </div>
  )
}

// ----------------------------------------------------------------- arrows

/** Arrows leave and arrive at whichever sides face each other. */
const LinkEdge = memo(function LinkEdge({ id, source, target, markerStart, markerEnd, label, selected, data }: EdgeProps) {
  const a = useInternalNode(source)
  const b = useInternalNode(target)
  if (!a || !b) return null
  const box = (node: NonNullable<typeof a>) => ({ ...node.internals.positionAbsolute, w: node.measured.width ?? WIDTH, h: node.measured.height ?? HEIGHT })
  const [s, t] = [box(a), box(b)]
  // Projects can be linked themselves and through their tasks. Then both arrows show, side by side.
  const shift = data?.beside ? 34 : 0
  const [scx, scy, tcx, tcy] = [s.x + s.w / 2, s.y + s.h / 2, t.x + t.w / 2, t.y + t.h / 2]
  const down = t.y >= s.y + s.h
  const up = s.y >= t.y + t.h
  const right = tcx > scx
  const [sx, sy, sp, tx, ty, tp] = down
    ? [scx + shift, s.y + s.h, Position.Bottom, tcx + shift, t.y, Position.Top]
    : up
      ? [scx + shift, s.y, Position.Top, tcx + shift, t.y + t.h, Position.Bottom]
      : [right ? s.x + s.w : s.x, scy + shift / 2, right ? Position.Right : Position.Left, right ? t.x : t.x + t.w, tcy + shift / 2, right ? Position.Left : Position.Right]
  const [path, labelX, labelY] = getSmoothStepPath({ sourceX: sx, sourceY: sy, sourcePosition: sp, targetX: tx, targetY: ty, targetPosition: tp, borderRadius: 8, offset: 14 })
  return <BaseEdge id={id} path={path} markerStart={markerStart} markerEnd={markerEnd} label={label} labelX={labelX + shift} labelY={labelY} interactionWidth={22} className={`arrow arrow-${data?.kind} ${selected ? 'arrow-selected' : ''}`} />
})

const nodeTypes = { item: ItemNode, junction: JunctionNode, draft: DraftNode }
const edgeTypes = { link: LinkEdge }

// ------------------------------------------------------------------ canvas

const viewports = new Map<string, Viewport>()

function useSwitch(name: string): [boolean, () => void] {
  const key = `dianote.graph.${name}`
  const [on, setOn] = useState(() => localStorage.getItem(key) === '1')
  return [on, () => { localStorage.setItem(key, on ? '0' : '1'); setOn(!on) }]
}

/** The graph of one project, or of all projects when there is none. */
export function GraphView({ projectId }: { projectId: string | null }) {
  return <ReactFlowProvider key={projectId ?? 'overview'}><Canvas projectId={projectId} /></ReactFlowProvider>
}

function Canvas({ projectId }: { projectId: string | null }) {
  const scope = projectId ?? 'overview'
  const items = useStore((state) => state.items)
  const junctions = useStore((state) => state.junctions)
  const graph = useGraph()
  const flow = useReactFlow()
  const canvas = useRef<HTMLDivElement>(null)
  const [hideClosed, toggleClosed] = useSwitch('hideClosed')
  const [hideNotes, toggleNotes] = useSwitch('hideNotes')
  const [draft, setDraft] = useState<Draft | null>(null)
  const [menu, setMenu] = useState<{ link: Link; x: number; y: number } | null>(null)
  const [through, setThrough] = useState<{ id: string; x: number; y: number } | null>(null)
  const [nodes, setNodes] = useState<Box$[]>([])
  const [selectedEdge, setSelectedEdge] = useState<string | null>(null)
  const dragging = useRef(false)
  const [drawAll, setDrawAll] = useState(false)

  // Everything that belongs here, whether or not a switch hides it.
  const members = useMemo(() => {
    const list = [...items.values()].filter((item) => !item.deleted_at && !item.archived &&
      (projectId ? item.project_id === projectId : item.type === 'project' && !isHidden(item, items)))
    const joints = [...junctions.values()].filter((junction) => !junction.deleted_at && junction.project_id === projectId)
    const ids = new Set([...list, ...joints].map(({ id }) => id))
    const links = graph.links.filter((link) => ids.has(link.from_id) && ids.has(link.to_id))
    // Tasks of other projects that ours wait on, or that wait on ours. They
    // are only visiting: their own graph decides where they really are.
    const away = new Map<string, Item>()
    const across: Cross[] = []
    if (projectId) {
      for (const link of graph.links) {
        if (link.kind !== 'then' || ids.has(link.from_id) === ids.has(link.to_id)) continue
        const arriving = ids.has(link.to_id)
        const far = arriving ? link.from_id : link.to_id
        // A junction elsewhere stands for the tasks behind it.
        const found = junctions.has(far) ? graph.neighbours(far, arriving ? 'before' : 'after').map((n) => n.item.id) : [far]
        for (const id of found) {
          const item = items.get(id)
          if (!item || item.project_id === projectId) continue
          away.set(id, item)
          across.push({ id: found[0] === far ? link.id : `${link.id} ${id}`, link, from: arriving ? id : link.from_id, to: arriving ? link.to_id : id })
        }
      }
    }
    return { list, joints, links, away: [...away.values()], across }
  }, [items, junctions, graph, projectId])

  const boxes = useMemo((): Box[] => [
    ...members.list.map((item) => ({ id: item.id, x: item.x, y: item.y, width: WIDTH, height: HEIGHT })),
    ...members.joints.map((joint) => ({ id: joint.id, x: joint.x, y: joint.y, width: JUNCTION_SIZE, height: JUNCTION_SIZE })),
  ], [members])
  // On the Overview, projects are also joined by links between what is in them.
  const inner = useMemo(() => {
    if (projectId) return []
    const ids = new Set(members.list.map((item) => item.id))
    const direct = new Set(members.links.flatMap((link) => [`${link.from_id} ${link.to_id}`, `${link.to_id} ${link.from_id}`]))
    return graph.projectLinks().filter(({ from, to }) => ids.has(from) && ids.has(to))
      .map((link) => ({ ...link, id: `inside ${link.from} ${link.to}`, beside: direct.has(`${link.from} ${link.to}`) }))
  }, [members, graph, projectId])
  const arrows = useMemo((): Arrow[] => [
    ...members.links.map((link) => ({ from: link.from_id, to: link.to_id, kind: link.kind })),
    // With links both ways neither project comes first, so they are only kept close.
    ...inner.map(({ from, to, forward, back }): Arrow => (back.length && !forward.length ? { from: to, to: from, kind: 'then' } : { from, to, kind: forward.length && !back.length ? 'then' : 'related' })),
  ], [members, inner])

  // Items made in a list have no place yet. Give them one, and leave the rest alone.
  const placed = useMemo(() => placeNew(boxes, arrows), [boxes, arrows])
  useEffect(() => {
    if (placed.size) saveQuietly(moveOps([...placed].map(([id, at]) => ({ id, ...at })), getState().junctions))
  }, [placed])

  const visitors = useMemo((): Box[] => members.away.map((item) => ({ id: item.id, x: null, y: null, width: WIDTH, height: HEIGHT })), [members])
  const visits = useMemo((): Arrow[] => members.across.map(({ from, to }) => ({ from, to, kind: 'then' })), [members])

  const shown = useMemo(() => {
    const position = new Map(boxes.map((box) => [box.id, placed.get(box.id) ?? { x: box.x!, y: box.y! }]))
    // Visitors stay beside the box they are linked to, wherever that goes.
    if (visitors.length) for (const [id, at] of placeNew([...boxes.map((box) => ({ ...box, ...position.get(box.id)! })), ...visitors], visits)) position.set(id, at)
    const away = new Set(visitors.map((box) => box.id))
    const visible = [...members.list, ...members.away].filter((item) =>
      !(hideClosed && (item.status === 'skipped' || item.status === 'cancelled')) && !(hideNotes && item.type === 'note'))
    const result: Box$[] = visible.map((item) => {
      const { items: before, projects } = graph.reasons(item)
      const names = [...before, ...projects].map((i) => (i.title || 'Untitled') + awayNote(i, item)).join(', ')
      const clash = graph.dateConflict(item)
      return {
        id: item.id, type: 'item' as const, position: position.get(item.id)!, width: WIDTH, height: HEIGHT, ariaLabel: titleOf(item) + (isMilestone(item) ? ', milestone' : '') + (away.has(item.id) ? awayNote(item, { project_id: projectId }) : ''), draggable: !away.has(item.id),
        data: {
          item, away: away.has(item.id) ? titleOf(items.get(item.project_id!)) : '', blockedBy: before.length, reason: names && `${before.length ? 'Blocked by' : 'Project blocked by'} ${names}`,
          clash: clash ? `Date conflict with “${clash.title || 'Untitled'}”` : '',
          ...(item.type === 'project' ? progress(item, items) : { done: 0, total: 0 }),
        },
      }
    })
    for (const joint of members.joints) result.push({ id: joint.id, type: 'junction', position: position.get(joint.id)!, width: JUNCTION_SIZE, height: JUNCTION_SIZE, ariaLabel: 'Junction', data: {} })
    return result
  }, [boxes, placed, visitors, visits, members, graph, items, hideClosed, hideNotes, projectId])

  // Keep the selection, and reuse unchanged boxes so they are not drawn again.
  useEffect(() => {
    if (dragging.current) return
    setNodes((current) => {
      const old = new Map(current.map((node) => [node.id, node]))
      const next = shown.map((node) => {
        const before = old.get(node.id)
        if (!before) return node
        const same = before.type === node.type && before.position.x === node.position.x && before.position.y === node.position.y && sameData(before.data, node.data)
        return same ? before : ({ ...before, ...node, data: node.data } as Box$)
      })
      if (draft) next.push({ id: 'draft', type: 'draft', position: draft, width: WIDTH, height: HEIGHT, data: { draft }, draggable: false, selectable: false })
      return next
    })
  }, [shown, draft])

  const edges = useMemo((): Edge[] => {
    const visible = new Set(shown.map((node) => node.id))
    const all = [...members.links.map((link): Cross => ({ id: link.id, link, from: link.from_id, to: link.to_id })), ...members.across]
    const list: Edge[] = all.filter(({ from, to }) => visible.has(from) && visible.has(to)).map(({ id, link, from, to }) => ({
      id, source: from, target: to, type: 'link', data: { kind: link.kind }, selected: id === selectedEdge,
      markerEnd: link.kind === 'then' ? { type: MarkerType.ArrowClosed, width: 18, height: 18, color: 'var(--arrow)' } : undefined,
    }))
    for (const { id, from, to, forward, back, related, beside } of inner) {
      if (!visible.has(from) || !visible.has(to)) continue
      const tip = { type: MarkerType.ArrowClosed, width: 13, height: 13, color: 'var(--arrow)', orient: 'auto-start-reverse' }
      const count = forward.length + back.length + related.length
      list.push({
        id, source: from, target: to, type: 'link', data: { kind: 'inside', beside }, label: `${count} ${count === 1 ? 'link' : 'links'}`, selected: through?.id === id,
        markerStart: back.length ? tip : undefined, markerEnd: forward.length ? tip : undefined,
      })
    }
    if (draft?.from) list.push({ id: 'draft', source: draft.from, target: 'draft', type: 'link', data: { kind: draft.type === 'note' ? 'related' : 'then' }, selectable: false })
    return list
  }, [members, inner, through, shown, draft, selectedEdge])

  const selectOnly = useCallback((id: string | null) => {
    setNodes((all) => all.map((node) => (!!node.selected === (node.id === id) ? node : { ...node, selected: node.id === id })))
  }, [])

  // Shortcuts such as S and D act on the selected box.
  const selected = nodes.filter((node) => node.selected)
  const onlySelected = selected.length === 1 && selected[0].type === 'item' ? selected[0].id : null
  useEffect(() => setActiveItem(onlySelected), [onlySelected])

  // A visiting task leads to the graph where it belongs.
  const openItem = useCallback((item: Item) =>
    go(!projectId ? `/project/${item.id}/graph` : item.project_id === projectId ? `/item/${item.id}` : `/project/${item.project_id}/graph`), [projectId])


  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement
      if (getUi().palette || getUi().question || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return
      if (event.key === 'Escape') {
        setMenu(null)
        setThrough(null)
        setSelectedEdge(null)
        selectOnly(null)
      } else if (event.key === 'Delete' || event.key === 'Backspace') {
        const ids = nodes.filter((node) => node.selected && node.type !== 'draft').map((node) => node.id)
        // Deleting a visitor only unlinks it. The task stays in its own project.
        const visiting = new Set(members.away.map((item) => item.id))
        const own = ids.filter((id) => !visiting.has(id))
        const unlink = members.across.filter(({ from, to }) => [from, to].some((id) => visiting.has(id) && ids.includes(id))).map(({ link }) => link.id)
        if (selectedEdge) removeLinks([linkOf(selectedEdge)])
        else if (own.length) void deleteNodes(own)
        else if (unlink.length) removeLinks([...new Set(unlink)])
        setMenu(null)
        setSelectedEdge(null)
        event.preventDefault()
        event.stopImmediatePropagation()
      } else if (event.key === 'Enter' && onlySelected && !target.closest('button, a')) {
        const item = getState().items.get(onlySelected)
        if (item) openItem(item)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [nodes, selectedEdge, onlySelected, selectOnly, openItem, members])

  const closeMenus = () => {
    setMenu(null)
    setThrough(null)
  }

  const newType: NewType = projectId ? 'task' : 'project'
  const startDraft = useCallback((point: { x: number; y: number }, from: string | null) => {
    const isNote = !!from && getState().items.get(from)?.type === 'note'
    setDraft({ x: point.x - WIDTH / 2, y: from ? point.y : point.y - HEIGHT / 2, from, type: isNote && projectId ? 'note' : newType })
  }, [newType, projectId])

  const drafts = useMemo(() => ({
    finish(title: string | null) {
      if (!draft) return
      setDraft(null)
      if (title) createAt(draft.type, title, draft, projectId, draft.from)
    },
    setType: (type: NewType) => setDraft((current) => current && { ...current, type }),
  }), [draft, projectId])

  const saveMoves = (moved: Node[]) => {
    dragging.current = false
    const { items, junctions } = getState()
    const moves = moved.map(({ id, position }) => ({ id, ...position })).filter(({ id, x, y }) => {
      const before = items.get(id) ?? junctions.get(id)
      return before && boxes.some((box) => box.id === id) && (before.x !== Math.round(x) || before.y !== Math.round(y))
    })
    if (moves.length) change(moveOps(moves, junctions), moves.length === 1 ? 'Moved a box' : `Moved ${moves.length} boxes`)
  }

  const tidyUp = () => {
    const visible = new Set(shown.map((node) => node.id))
    // Visitors take part so that there is room for them, but are not moved in their own graph.
    const own = new Set(boxes.map((box) => box.id))
    const moves = [...tidy([...boxes, ...visitors].filter((box) => visible.has(box.id)), [...arrows, ...visits])].filter(([id]) => own.has(id)).map(([id, at]) => ({ id, ...at }))
    const { items, junctions } = getState()
    const real = moves.filter(({ id, x, y }) => { const before = items.get(id) ?? junctions.get(id); return before?.x !== x || before.y !== y })
    if (!real.length) return toast('Already tidy')
    if (change(moveOps(real, junctions), 'Tidied the graph', true)) setTimeout(() => void flow.fitView({ maxZoom: 1, padding: 0.15, duration: 250 }), 50)
  }

  const center = () => {
    const area = canvas.current!.getBoundingClientRect()
    return flow.screenToFlowPosition({ x: area.x + area.width / 2, y: area.y + area.height / 2 })
  }

  /** A copy of the whole graph, moved so that its top left corner is in view. */
  const takePicture = async () => {
    setDrawAll(true)
    // Large graphs only draw what is in view, so give the rest a moment to appear.
    await new Promise((resolve) => setTimeout(resolve, nodes.length > 150 ? 500 : 50))
    try {
      const content = canvas.current!.querySelector('.react-flow')!.cloneNode(true) as HTMLElement
      content.querySelectorAll('.react-flow__background, .react-flow__panel, .react-flow__handle').forEach((el) => el.remove())
      const area = flow.getNodesBounds(nodes)
      const room = 30 // Arrows may pass around the outer boxes.
      content.querySelector<HTMLElement>('.react-flow__viewport')!.style.transform = `translate(${room - area.x}px, ${room - area.y}px)`
      return { title: projectId ? titleOf(items.get(projectId)) : 'Overview', kind: 'graph' as const, content, width: area.width + 2 * room, height: area.height + 2 * room }
    } finally {
      setDrawAll(false)
    }
  }

  const saved = viewports.get(scope)
  const insideLink = through && inner.find(({ id }) => id === through.id)
  const insideCount = insideLink ? insideLink.forward.length + insideLink.back.length + insideLink.related.length : 0
  const link = menu && getState().links.get(menu.link.id)
  const touchesJunction = link && (junctions.has(link.from_id) || junctions.has(link.to_id))
  const touchesNote = link && (items.get(link.from_id)?.type === 'note' || items.get(link.to_id)?.type === 'note')

  return (
    <DraftContext value={drafts}>
      <div className="graph">
      <div className="graph-tools">
        <button className="button" onClick={() => startDraft(center(), null)}><Icon name="plus" /> {projectId ? 'Task' : 'Project'}</button>
        <button className="button" onClick={() => addJunction(center(), projectId)} title="A junction waits for everything leading into it"><span className="junction-mark" /> Junction</button>
        <button className="button" onClick={tidyUp} title="Arrange from top to bottom">Tidy</button>
        <button className="button" aria-pressed={hideClosed} onClick={toggleClosed}>Hide skipped and cancelled</button>
        {projectId && <button className="button" aria-pressed={hideNotes} onClick={toggleNotes}>Hide notes</button>}
        {nodes.length > 0 && <ExportButton take={takePicture} />}
      </div>
      <div
        className="graph-canvas" ref={canvas}
        onDoubleClick={(event: MouseEvent) => {
          if ((event.target as HTMLElement).classList.contains('react-flow__pane')) startDraft(flow.screenToFlowPosition({ x: event.clientX, y: event.clientY }), null)
        }}
      >
        <ReactFlow<Box$, Edge>
          nodes={nodes} edges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes}
          onNodesChange={(changes) => setNodes((all) => changes.applyTo(all))}
          connectionMode={ConnectionMode.Loose} connectionRadius={12} deleteKeyCode={null} zoomOnDoubleClick={false} minZoom={0.15} maxZoom={2}
          onlyRenderVisibleElements={nodes.length > 150 && !drawAll} nodeDragThreshold={3}
          defaultViewport={saved} fitView={!saved} fitViewOptions={{ maxZoom: 1, padding: 0.15 }}
          onMoveEnd={(_, viewport) => viewports.set(scope, viewport)}
          onNodeDragStart={() => { dragging.current = true; closeMenus() }}
          onNodeDragStop={(_, node, all) => saveMoves(all.length ? all : [node])}
          onSelectionDragStart={() => { dragging.current = true }}
          onSelectionDragStop={(_, all) => saveMoves(all)}
          onNodeClick={() => { closeMenus(); setSelectedEdge(null) }}
          onNodeDoubleClick={(_, node) => node.type === 'item' && openItem(node.data.item)}
          onPaneClick={() => { closeMenus(); setSelectedEdge(null) }}
          onMoveStart={closeMenus}
          onEdgeClick={(event, edge) => {
            const area = canvas.current!.getBoundingClientRect()
            setThrough(edge.data?.kind === 'inside' ? { id: edge.id, x: event.clientX - area.x, y: event.clientY - area.y } : null)
            const clicked = getState().links.get(linkOf(edge.id))
            if (!clicked) {
              setMenu(null)
              return setSelectedEdge(null)
            }
            selectOnly(null)
            setSelectedEdge(edge.id)
            setMenu({ link: clicked, x: event.clientX - area.x, y: event.clientY - area.y })
          }}
          onConnectEnd={(event, connection) => {
            const from = connection.fromNode?.id
            if (!from) return
            const { clientX: x, clientY: y } = 'changedTouches' in event ? event.changedTouches[0] : event
            const under = document.elementsFromPoint(x, y)
            const idOf = (selector: string) => under.map((el) => el.closest(selector)?.getAttribute('data-id')).find((id) => id && id !== 'draft')
            const node = idOf('.react-flow__node') ?? connection.toNode?.id
            if (node) {
              if (node === from) return
              const visiting = (id: string) => members.away.some((item) => item.id === id)
              if (visiting(from) && visiting(node)) return toast('Both are in other projects. Link them there.')
              return connect(from, node)
            }
            const point = flow.screenToFlowPosition({ x, y })
            const edge = idOf('.react-flow__edge')
            if (edge?.startsWith('inside ')) return toast('This arrow stands for links inside the projects. Change them there.')
            if (edge) return mergeInto(from, linkOf(edge), point, projectId)
            if (under.some((el) => el.classList.contains('react-flow__pane'))) startDraft(point, from)
          }}
        >
          <Background gap={20} size={1} color="var(--dots)" />
          <Controls showInteractive={false} position="bottom-right" />
        </ReactFlow>
        {!nodes.length && <p className="graph-empty">Double-click anywhere to add {projectId ? 'a task' : 'a project'}.</p>}
        {insideLink && through && (
          <div className="graph-menu inside-links" role="dialog" aria-label="Links between these projects" style={{ left: `min(${through.x}px, 100% - 350px)`, top: through.y }}>
            {[...insideLink.forward, ...insideLink.back, ...insideLink.related.map((pair) => [...pair, true] as const)].slice(0, 12).map(([a, b, related]) => (
              <div key={a.id + b.id + !!related}>
                <PageLink to={`/item/${a.id}`} className="ellipsis">{titleOf(items.get(a.id))}</PageLink>
                <span className="muted" title={related ? 'Related' : 'Then'}>{related ? '–' : '→'}</span>
                <PageLink to={`/item/${b.id}`} className="ellipsis">{titleOf(items.get(b.id))}</PageLink>
              </div>
            ))}
            {insideCount > 12 && <p className="muted small">and {insideCount - 12} more</p>}
          </div>
        )}
        {menu && link && !link.deleted_at && (
          <div className="graph-menu" role="menu" style={{ left: menu.x, top: menu.y }}>
            {!touchesJunction && !touchesNote && <button role="menuitem" onClick={() => { setKind(link.id, link.kind === 'then' ? 'related' : 'then'); setMenu(null) }}>Change to {link.kind === 'then' ? 'related' : 'then'}</button>}
            {!touchesJunction && link.kind === 'then' && <button role="menuitem" onClick={() => { reverse(link.id); setMenu(null) }}>Reverse</button>}
            <button role="menuitem" onClick={() => { removeLinks([link.id]); setMenu(null); setSelectedEdge(null) }}>Delete link</button>
          </div>
        )}
      </div>
      </div>
    </DraftContext>
  )
}

const setActiveItem = (id: string | null) => { setActive(id) }

function sameData(a: object, b: object) {
  const [x, y] = [a as Record<string, unknown>, b as Record<string, unknown>]
  return Object.keys(y).every((key) => x[key] === y[key])
}

import {
  Background, BaseEdge, ConnectionMode, Controls, type Edge, type EdgeProps, getSmoothStepPath, Handle, MarkerType,
  type Node, type NodeProps, Position, ReactFlow, ReactFlowProvider, useInternalNode, useReactFlow, type Viewport,
} from '@xyflow/react'
import { createContext, memo, type MouseEvent, use, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Item, Link } from '../../shared/items'
import { deleteNodes, removeLinks } from '../actions'
import { Icon, ItemIcon, TypeIcon } from '../icons'
import { isClosed, isHidden, progress, STATUS_LABEL, titleOf, urgency } from '../items'
import { formatDate } from '../../shared/dates'
import { go } from '../router'
import { change, getState, saveQuietly, toast, useGraph, useStore } from '../store'
import { getUi, setActive } from '../ui'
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
type ItemNodeData = { item: Item; blockedBy: number; reason: string; clash: string; done: number; total: number }
type Box$ = Node<ItemNodeData, 'item'> | Node<Record<string, never>, 'junction'> | Node<{ draft: Draft }, 'draft'>

const DraftContext = createContext<{ finish(title: string | null): void; setType(type: NewType): void }>(null!)

// ------------------------------------------------------------------ boxes

/** Arrows can be pulled from any edge of a box. Direction is where the drag began. */
const Handles = () =>
  [Position.Top, Position.Right, Position.Bottom, Position.Left].map((side) => <Handle key={side} id={side} type="source" position={side} />)

const ItemNode = memo(function ItemNode({ data, selected }: NodeProps<Node<ItemNodeData, 'item'>>) {
  const { item, blockedBy, reason, clash, done, total } = data
  const urgent = urgency(item)
  const state = item.type === 'note' ? 'Note' : isClosed(item) || item.status === 'doing' ? STATUS_LABEL[item.status!] : blockedBy ? `Blocked by ${blockedBy}` : reason ? 'Project blocked' : 'Ready'
  const look = item.type === 'note' ? 'note' : item.status
  return (
    <div className={`box box-${look} ${reason ? 'box-blocked' : ''} ${selected ? 'box-selected' : ''}`} title={reason || undefined}>
      <div className="box-title"><ItemIcon item={item.type === 'project' ? { ...item, type: 'task' } : item} /><span>{titleOf(item)}</span></div>
      <div className="box-info">
        <span className={state === 'Ready' ? 'box-ready' : ''}>{state}{reason && item.status === 'doing' && ' · blocked'}</span>
        {item.type === 'project' && total > 0 && <span>{done} of {total} done</span>}
        {clash && <span className="due-today" title={clash}><Icon name="warn" /> Dates</span>}
        {item.due_date && <span className={urgent === 'Overdue' ? 'overdue' : urgent ? 'due-today' : ''}>{urgent === 'Overdue' ? 'Overdue' : urgent ?? formatDate(item.due_date)}</span>}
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
const LinkEdge = memo(function LinkEdge({ id, source, target, markerEnd, selected, data }: EdgeProps) {
  const a = useInternalNode(source)
  const b = useInternalNode(target)
  if (!a || !b) return null
  const box = (node: NonNullable<typeof a>) => ({ ...node.internals.positionAbsolute, w: node.measured.width ?? WIDTH, h: node.measured.height ?? HEIGHT })
  const [s, t] = [box(a), box(b)]
  const [scx, scy, tcx, tcy] = [s.x + s.w / 2, s.y + s.h / 2, t.x + t.w / 2, t.y + t.h / 2]
  const down = t.y >= s.y + s.h
  const up = s.y >= t.y + t.h
  const right = tcx > scx
  const [sx, sy, sp, tx, ty, tp] = down
    ? [scx, s.y + s.h, Position.Bottom, tcx, t.y, Position.Top]
    : up
      ? [scx, s.y, Position.Top, tcx, t.y + t.h, Position.Bottom]
      : [right ? s.x + s.w : s.x, scy, right ? Position.Right : Position.Left, right ? t.x : t.x + t.w, tcy, right ? Position.Left : Position.Right]
  const [path] = getSmoothStepPath({ sourceX: sx, sourceY: sy, sourcePosition: sp, targetX: tx, targetY: ty, targetPosition: tp, borderRadius: 8, offset: 14 })
  return <BaseEdge id={id} path={path} markerEnd={markerEnd} interactionWidth={22} className={`arrow arrow-${data?.kind} ${selected ? 'arrow-selected' : ''}`} />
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
  const [nodes, setNodes] = useState<Box$[]>([])
  const [selectedEdge, setSelectedEdge] = useState<string | null>(null)
  const dragging = useRef(false)

  // Everything that belongs here, whether or not a switch hides it.
  const members = useMemo(() => {
    const list = [...items.values()].filter((item) => !item.deleted_at && !item.archived &&
      (projectId ? item.project_id === projectId : item.type === 'project' && !isHidden(item, items)))
    const joints = [...junctions.values()].filter((junction) => !junction.deleted_at && junction.project_id === projectId)
    const ids = new Set([...list, ...joints].map(({ id }) => id))
    const links = graph.links.filter((link) => ids.has(link.from_id) && ids.has(link.to_id))
    return { list, joints, links }
  }, [items, junctions, graph, projectId])

  const boxes = useMemo((): Box[] => [
    ...members.list.map((item) => ({ id: item.id, x: item.x, y: item.y, width: WIDTH, height: HEIGHT })),
    ...members.joints.map((joint) => ({ id: joint.id, x: joint.x, y: joint.y, width: JUNCTION_SIZE, height: JUNCTION_SIZE })),
  ], [members])
  const arrows = useMemo((): Arrow[] => members.links.map((link) => ({ from: link.from_id, to: link.to_id, kind: link.kind })), [members])

  // Items made in a list have no place yet. Give them one, and leave the rest alone.
  const placed = useMemo(() => placeNew(boxes, arrows), [boxes, arrows])
  useEffect(() => {
    if (placed.size) saveQuietly(moveOps([...placed].map(([id, at]) => ({ id, ...at })), getState().junctions))
  }, [placed])

  const shown = useMemo(() => {
    const position = new Map(boxes.map((box) => [box.id, placed.get(box.id) ?? { x: box.x!, y: box.y! }]))
    const visible = members.list.filter((item) =>
      !(hideClosed && (item.status === 'skipped' || item.status === 'cancelled')) && !(hideNotes && item.type === 'note'))
    const result: Box$[] = visible.map((item) => {
      const { items: before, projects } = graph.reasons(item)
      const names = [...before, ...projects].map((i) => i.title || 'Untitled').join(', ')
      const clash = graph.dateConflict(item)
      return {
        id: item.id, type: 'item' as const, position: position.get(item.id)!, width: WIDTH, height: HEIGHT, ariaLabel: titleOf(item),
        data: {
          item, blockedBy: before.length, reason: names && `${before.length ? 'Blocked by' : 'Project blocked by'} ${names}`,
          clash: clash ? `Date conflict with “${clash.title || 'Untitled'}”` : '',
          ...(item.type === 'project' ? progress(item, items) : { done: 0, total: 0 }),
        },
      }
    })
    for (const joint of members.joints) result.push({ id: joint.id, type: 'junction', position: position.get(joint.id)!, width: JUNCTION_SIZE, height: JUNCTION_SIZE, ariaLabel: 'Junction', data: {} })
    return result
  }, [boxes, placed, members, graph, items, hideClosed, hideNotes])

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
    const list: Edge[] = members.links.filter((link) => visible.has(link.from_id) && visible.has(link.to_id)).map((link) => ({
      id: link.id, source: link.from_id, target: link.to_id, type: 'link', data: { kind: link.kind }, selected: link.id === selectedEdge,
      markerEnd: link.kind === 'then' ? { type: MarkerType.ArrowClosed, width: 18, height: 18, color: 'var(--arrow)' } : undefined,
    }))
    if (draft?.from) list.push({ id: 'draft', source: draft.from, target: 'draft', type: 'link', data: { kind: draft.type === 'note' ? 'related' : 'then' }, selectable: false })
    return list
  }, [members, shown, draft, selectedEdge])

  const selectOnly = useCallback((id: string | null) => {
    setNodes((all) => all.map((node) => (!!node.selected === (node.id === id) ? node : { ...node, selected: node.id === id })))
  }, [])

  // Shortcuts such as S and D act on the selected box.
  const selected = nodes.filter((node) => node.selected)
  const onlySelected = selected.length === 1 && selected[0].type === 'item' ? selected[0].id : null
  useEffect(() => setActiveItem(onlySelected), [onlySelected])

  const openItem = useCallback((item: Item) => go(projectId ? `/item/${item.id}` : `/project/${item.id}/graph`), [projectId])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement
      if (getUi().palette || getUi().question || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return
      if (event.key === 'Escape') {
        setMenu(null)
        setSelectedEdge(null)
        selectOnly(null)
      } else if (event.key === 'Delete' || event.key === 'Backspace') {
        const ids = nodes.filter((node) => node.selected && node.type !== 'draft').map((node) => node.id)
        if (selectedEdge) removeLinks([selectedEdge])
        else if (ids.length) void deleteNodes(ids)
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
  }, [nodes, selectedEdge, onlySelected, selectOnly, openItem])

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
      return before && (before.x !== Math.round(x) || before.y !== Math.round(y))
    })
    if (moves.length) change(moveOps(moves, junctions), moves.length === 1 ? 'Moved a box' : `Moved ${moves.length} boxes`)
  }

  const tidyUp = () => {
    const visible = new Set(shown.map((node) => node.id))
    const moves = [...tidy(boxes.filter((box) => visible.has(box.id)), arrows)].map(([id, at]) => ({ id, ...at }))
    const { items, junctions } = getState()
    const real = moves.filter(({ id, x, y }) => { const before = items.get(id) ?? junctions.get(id); return before?.x !== x || before.y !== y })
    if (!real.length) return toast('Already tidy')
    if (change(moveOps(real, junctions), 'Tidied the graph', true)) setTimeout(() => void flow.fitView({ maxZoom: 1, padding: 0.15, duration: 250 }), 50)
  }

  const center = () => {
    const area = canvas.current!.getBoundingClientRect()
    return flow.screenToFlowPosition({ x: area.x + area.width / 2, y: area.y + area.height / 2 })
  }

  const saved = viewports.get(scope)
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
          onlyRenderVisibleElements={nodes.length > 150} nodeDragThreshold={3}
          defaultViewport={saved} fitView={!saved} fitViewOptions={{ maxZoom: 1, padding: 0.15 }}
          onMoveEnd={(_, viewport) => viewports.set(scope, viewport)}
          onNodeDragStart={() => { dragging.current = true; setMenu(null) }}
          onNodeDragStop={(_, node, all) => saveMoves(all.length ? all : [node])}
          onSelectionDragStart={() => { dragging.current = true }}
          onSelectionDragStop={(_, all) => saveMoves(all)}
          onNodeClick={() => { setMenu(null); setSelectedEdge(null) }}
          onNodeDoubleClick={(_, node) => node.type === 'item' && openItem(node.data.item)}
          onPaneClick={() => { setMenu(null); setSelectedEdge(null) }}
          onMoveStart={() => setMenu(null)}
          onEdgeClick={(event, edge) => {
            const area = canvas.current!.getBoundingClientRect()
            const clicked = getState().links.get(edge.id)
            if (!clicked) return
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
            if (node) return node === from ? undefined : connect(from, node)
            const point = flow.screenToFlowPosition({ x, y })
            const edge = idOf('.react-flow__edge')
            if (edge) return mergeInto(from, edge, point, projectId)
            if (under.some((el) => el.classList.contains('react-flow__pane'))) startDraft(point, from)
          }}
        >
          <Background gap={20} size={1} color="var(--dots)" />
          <Controls showInteractive={false} position="bottom-right" />
        </ReactFlow>
        {!nodes.length && <p className="graph-empty">Double-click anywhere to add {projectId ? 'a task' : 'a project'}.</p>}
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

import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { formatDate, today } from '../../shared/dates'
import type { Item } from '../../shared/items'
import { Icon, ItemIcon } from '../icons'
import { awayNote, isClosed, isHidden, isMilestone, progress, STATUS_LABEL, titleOf, waitingFor } from '../items'
import { useGraph, useStore } from '../store'
import { ExportButton } from '../views/ExportButton'
import { Link } from '../views/Sidebar'
import { dateOf, dayOf, inOrder, Schedule, type Span } from './schedule'

const NAMES = 270
const ROW = 36
const HEAD = 46
const BAR = 18
const TEN_YEARS = 3650
const ZOOM = { days: 34, weeks: 11, months: 3.6 }
type Zoom = keyof typeof ZOOM
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

const days = (count: number) => `${count} ${count === 1 ? 'day' : 'days'}`

function describe(item: Item, span: Span) {
  const length = span.end - span.start + 1
  const kind = isMilestone(item) ? 'Milestone. ' : ''
  const from = formatDate(dateOf(span.start)) + (span.guessStart ? ' (estimated)' : '')
  const to = formatDate(dateOf(span.end)) + (span.guessEnd ? ' (estimated)' : '')
  const late = span.late === null ? '' : item.type === 'project' ? `, but its tasks run to ${formatDate(dateOf(span.late))}` : `, ${days(span.late - span.end)} overdue`
  return `${kind}${STATUS_LABEL[item.status!]}, ${from} to ${to}, ${days(length)}${late}`
}

/** One project, or all of them, as bars over time. It only shows things: nothing here can be changed. */
export function Timeline({ projectId }: { projectId: string | null }) {
  const items = useStore((state) => state.items)
  const graph = useGraph()
  const now = today()
  const [chosen, setZoom] = useState<Zoom | null>(null)
  const [lit, setLit] = useState<string | null>(null)
  const scroller = useRef<HTMLDivElement>(null)

  const { rows, links } = useMemo(() => {
    const schedule = new Schedule(items, graph, now)
    const list = new Map([...items.values()]
      .filter((item) => (projectId ? item.project_id === projectId && item.type === 'task' && !item.archived : item.type === 'project' && !isHidden(item, items)) && !item.deleted_at && schedule.span(item.id))
      .map((item) => [item.id, item]))
    // Tasks elsewhere that these wait on, or that wait on these.
    if (projectId) {
      for (const item of [...list.values()]) {
        for (const near of [...graph.neighbours(item.id, 'before'), ...graph.neighbours(item.id, 'after')]) {
          const other = items.get(near.item.id)
          if (other && other.project_id !== projectId && schedule.span(other.id)) list.set(other.id, other)
        }
      }
    }
    const rows = inOrder([...list.values()], graph, schedule).map((item) => ({ item, span: schedule.span(item.id)!, milestones: [] as { item: Item; span: Span }[] }))
    // A project's row shows the milestones inside it.
    const rowOf = new Map(rows.map((row) => [row.item.id, row]))
    for (const item of items.values()) {
      if (!isMilestone(item) || item.deleted_at || item.archived) continue
      const span = schedule.span(item.id)
      if (span) rowOf.get(projectId ? item.id : (item.project_id ?? ''))?.milestones.push({ item, span })
    }
    const links = rows.flatMap(({ item }) => graph.neighbours(item.id, 'before').filter((n) => list.has(n.item.id)).map((n) => ({ from: n.item.id, to: item.id, soft: false })))
    if (!projectId) {
      for (const { from, to, forward, back } of graph.projectLinks()) {
        if (!list.has(from) || !list.has(to)) continue
        if (forward.length) links.push({ from, to, soft: true })
        if (back.length) links.push({ from: to, to: from, soft: true })
      }
    }
    return { rows, links }
  }, [items, graph, now, projectId])

  const current = dayOf(now)
  // Dates very far away would make the page endless, so bars stop there.
  const clamp = (day: number) => Math.min(Math.max(day, current - TEN_YEARS), current + TEN_YEARS)
  const first = Math.min(current, ...rows.map(({ span }) => clamp(span.start))) - 7
  const last = Math.max(current, ...rows.map(({ span }) => clamp(span.late ?? span.end)))
  const zoom: Zoom = chosen ?? (last - first < 45 ? 'days' : last - first < 150 ? 'weeks' : 'months')
  const size = ZOOM[zoom]
  const total = Math.max(last - first + 21, Math.ceil(1600 / size))
  const x = (day: number) => (clamp(day) - first) * size

  const goToToday = () => {
    const area = scroller.current
    if (area) area.scrollLeft = x(current) - (area.clientWidth - NAMES) / 4
  }
  // Start with today in view, and stay there when zooming.
  useLayoutEffect(goToToday, [zoom, projectId])

  const ticks = useMemo(() => {
    const months: { day: number; label: string }[] = []
    const marks: { day: number; label: string; weekend: boolean }[] = []
    for (let day = first; day < first + total; day++) {
      const date = dateOf(day)
      const weekday = (day + 4) % 7
      if (day === first || date.endsWith('-01')) {
        const month = +date.slice(5, 7) - 1
        // A label squeezed in just before the next month would overlap it.
        const room = (new Date(Date.UTC(+date.slice(0, 4), month + 1, 1)).getTime() / 864e5 - day) * size
        months.push({ day, label: room < 66 ? (room < 30 ? '' : MONTHS[month]) : `${MONTHS[month]} ${date.slice(0, 4)}` })
      }
      if (zoom === 'days' || (zoom === 'weeks' && weekday === 1)) marks.push({ day, label: String(+date.slice(8)), weekend: weekday === 0 || weekday === 6 })
    }
    return { months, marks }
  }, [first, total, zoom, size])

  if (!rows.length) return <p className="empty">{projectId ? 'Nothing to show yet. Tasks appear here once you add them.' : 'Nothing to show yet. Projects appear here once you add them.'}</p>

  const place = new Map(rows.map((row, index) => [row.item.id, { ...row, index }]))
  const width = (from: number, to: number) => Math.max(x(to) + size - x(from), 6)
  const height = rows.length * ROW

  const takePicture = () => {
    const content = scroller.current!.querySelector('.timeline-inner')!.cloneNode(true) as HTMLElement
    content.querySelector('.timeline-corner')!.textContent = ''
    // Without the empty weeks after the last bar.
    const wide = Math.min(total, Math.max(last - first + 8, 600 / size)) * size
    return {
      title: projectId ? titleOf(items.get(projectId)) : 'Overview', kind: 'timeline' as const, content, width: NAMES + wide, height: HEAD + height,
      legend: [...scroller.current!.parentElement!.querySelectorAll('.legend')],
    }
  }

  return (
    <div className="timeline">
      <div className="graph-tools">
        <div className="segmented" role="radiogroup" aria-label="Zoom">
          {(Object.keys(ZOOM) as Zoom[]).map((option) => (
            <label key={option}><input type="radio" name="zoom" checked={zoom === option} onChange={() => setZoom(option)} /> {option[0].toUpperCase() + option.slice(1)}</label>
          ))}
        </div>
        <button className="button" onClick={goToToday}>Today</button>
        <ExportButton take={takePicture} />
        <span className="grow" />
        <span className="legend"><i className="bar bar-todo" /> Your dates</span>
        <span className="legend"><i className="bar bar-todo guess" /> Estimated</span>
        <span className="legend"><i className="bar-late" /> Late</span>
        {rows.some((row) => row.milestones.length) && <span className="legend"><b className="diamond" /> Milestone</span>}
      </div>
      <div className="timeline-scroll" ref={scroller} tabIndex={0} role="region" aria-label="Timeline">
        <div className="timeline-inner" style={{ width: NAMES + total * size, height: HEAD + height }}>
          <div className="timeline-head" style={{ height: HEAD }}>
            <div className="timeline-corner muted small" style={{ width: NAMES }}>Read-only. Open an item to change it.</div>
            {ticks.months.map(({ day, label }, i) => (
              <span key={day} className="month" style={{ left: NAMES + (day - first) * size, width: ((ticks.months[i + 1]?.day ?? first + total) - day) * size }}>
                <span style={{ left: NAMES }}>{label}</span>
              </span>
            ))}
            {ticks.marks.map(({ day, label, weekend }) => <span key={day} className={`mark ${weekend ? 'weekend' : ''}`} style={{ left: NAMES + (day - first) * size, width: zoom === 'days' ? size : undefined }}>{label}</span>)}
            <span className="today-label" style={{ left: NAMES + x(current) + size / 2 }}>Today</span>
          </div>
          <div className="timeline-lines" style={{ left: NAMES, top: HEAD, height }} aria-hidden="true">
            {(zoom === 'months' ? ticks.months.slice(1) : zoom === 'weeks' ? ticks.marks : ticks.marks.filter(({ day }) => (day + 4) % 7 === 1)).map(({ day }) => <i key={day} style={{ left: (day - first) * size }} />)}
            <i className="today-line" style={{ left: x(current) + size / 2 }} />
          </div>
          <svg className="timeline-links" style={{ left: NAMES, top: HEAD }} width={total * size} height={height} aria-hidden="true">
            <defs>
              {['', 'clash', 'lit'].map((kind) => <marker key={kind} id={`tip${kind}`} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="8" markerHeight="8" markerUnits="userSpaceOnUse" orient="auto"><path className={`tip ${kind}`} d="M0 0 8 4 0 8z" /></marker>)}
            </defs>
            {links.map(({ from, to, soft }) => {
              const [a, b] = [place.get(from)!, place.get(to)!]
              const finish = a.span.late ?? a.span.end
              // Finished work cannot clash any more.
              const clash = !soft && !isClosed(a.item) && !isClosed(b.item) && b.span.start <= finish
              const kind = lit === from || lit === to ? 'lit' : clash ? 'clash' : ''
              const right = x(a.span.start) + width(a.span.start, finish)
              const x1 = right - Math.min(10, (right - x(a.span.start)) / 2)
              const x2 = x(b.span.start)
              const down = b.index > a.index ? 1 : -1
              const y1 = a.index * ROW + ROW / 2 + (down * BAR) / 2
              const y2 = b.index * ROW + ROW / 2
              const d = x2 >= x1 + 9 ? `M${x1} ${y1}V${y2}H${x2 - 1}` : `M${x1} ${y1}V${y2 - (down * ROW) / 2}H${x2 - 9}V${y2}H${x2 - 1}`
              return <path key={`${from}${to}${soft}`} data-from={from} data-to={to} className={`step ${kind} ${soft ? 'soft' : ''}`} d={d} markerEnd={`url(#tip${kind})`} />
            })}
          </svg>
          <ol>
            {rows.map(({ item, span, milestones }) => {
              const away = !!projectId && item.project_id !== projectId
              const waiting = waitingFor(item)
              const text = [describe(item, span), waiting].filter(Boolean).join('. ')
              const { done, total: all } = item.type === 'project' ? progress(item, items) : { done: 0, total: 0 }
              const look = item.status !== 'todo' ? item.status : waiting ? 'blocked' : 'todo'
              const length = span.end - span.start + 1
              const to = item.type === 'project' ? `/project/${item.id}/timeline` : `/item/${item.id}`
              return (
                <li key={item.id} data-id={item.id} style={{ height: ROW }} onMouseEnter={() => setLit(item.id)} onMouseLeave={() => setLit(null)} onFocus={() => setLit(item.id)} onBlur={() => setLit(null)}>
                  <Link to={to} className={`timeline-name ${waiting ? 'blocked' : ''}`} style={{ width: NAMES }} title={text}>
                    {item.type === 'project' ? <Icon name="project" /> : <ItemIcon item={item} />}
                    <span className="grow ellipsis">{titleOf(item)}{away && <span className="muted">{awayNote(item, { project_id: projectId })}</span>}</span>
                    <span className="muted small">{all > 0 ? `${done}/${all} · ` : ''}{span.guessStart || span.guessEnd ? '~' : ''}{length} d</span>
                  </Link>
                  {span.late !== null && <i className="bar-late" style={{ left: NAMES + x(span.start), width: width(span.start, span.late) }} />}
                  <Link to={to} mouseOnly className={`bar bar-${look} ${span.guessStart || span.guessEnd ? 'guess' : ''} ${away ? 'bar-away' : ''} ${isMilestone(item) ? 'bar-milestone' : ''}`} style={{ left: NAMES + x(span.start), width: width(span.start, span.end) }} title={`${titleOf(item)}: ${text}`}>
                    {all > 0 && <i className="bar-progress" style={{ width: `${(100 * done) / all}%` }} />}
                  </Link>
                  {milestones.map(({ item: milestone, span: when }) => (
                    <Link
                      key={milestone.id} to={`/item/${milestone.id}`} mouseOnly style={{ left: NAMES + x(when.end) + size }}
                      className={`diamond ${milestone.status === 'done' ? 'diamond-done' : when.guessEnd ? 'diamond-guess' : ''}`}
                      title={`Milestone: ${titleOf(milestone)}, ${milestone.status === 'done' ? 'done' : when.guessEnd ? 'estimated for' : 'due'} ${formatDate(dateOf(when.end))}`}
                    />
                  ))}
                </li>
              )
            })}
          </ol>
        </div>
      </div>
    </div>
  )
}

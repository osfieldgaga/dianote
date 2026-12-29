import { type FormEvent, type ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import { formatDate, today } from '../../shared/dates'
import type { Item } from '../../shared/items'
import { toggleArchive } from '../actions'
import { Icon, ItemIcon, TypeIcon } from '../icons'
import { type Group, groupItems, isClosed, isHidden, nextTasks, pathOf, progress, STATUS_LABEL, titleOf, toggleDone, urgency, waitingFor } from '../items'
import { go, type Tab } from '../router'
import { create, useGraph, useStore } from '../store'
import { getUi, openPalette, setActive, useUi } from '../ui'
import { lastType, rememberType } from './Palette'
import { Link } from './Sidebar'

const inSentence = (date: string) => formatDate(date).replace(/^(Today|Tomorrow|Yesterday)$/, (word) => word.toLowerCase())

export function Dates({ item }: { item: Item }) {
  const urgent = urgency(item)
  const clash = useGraph().dateConflict(item)
  const starts = item.start_date && item.start_date > today() && !isClosed(item)
  return (
    <>
      {clash && <span className="date due-today" title={`Date conflict with “${clash.title || 'Untitled'}”`}><Icon name="warn" /> Date conflict</span>}
      {starts && <span className="date">Starts {inSentence(item.start_date!)}</span>}
      {item.due_date && (
        <span className={`date ${urgent === 'Overdue' ? 'overdue' : urgent ? 'due-today' : ''}`}>
          {urgent === 'Due today' ? urgent : `${urgent === 'Overdue' ? 'Overdue · ' : 'Due '}${inSentence(item.due_date)}`}
        </span>
      )}
    </>
  )
}

function Row({ item, active, project }: { item: Item; active: boolean; project?: Item }) {
  const ref = useRef<HTMLDivElement>(null)
  useGraph()
  const waiting = waitingFor(item)
  useEffect(() => { if (active) ref.current?.scrollIntoView({ block: 'nearest' }) }, [active])
  return (
    <div ref={ref} className={`row ${active ? 'active' : ''} ${isClosed(item) ? 'closed' : ''} ${waiting ? 'blocked' : ''}`} data-id={item.id} onMouseMove={() => setActive(item.id)}>
      {item.type === 'task' ? (
        <button
          className="tick" aria-label={item.status === 'done' ? `Reopen ${titleOf(item)}` : `Mark ${titleOf(item)} as done`}
          title={STATUS_LABEL[item.status!]} onClick={() => toggleDone(item)}
          onContextMenu={(event) => { event.preventDefault(); openPalette('status', item.id) }}
        ><ItemIcon item={item} /></button>
      ) : <span className="tick"><ItemIcon item={item} /></span>}
      <Link to={pathOf(item)} className={`grow ellipsis title ${item.status === 'cancelled' ? 'struck' : ''}`}>{titleOf(item)}</Link>
      {waiting && <span className="waiting ellipsis" title={waiting}>{waiting}</span>}
      {project && <span className="tag ellipsis">{titleOf(project)}</span>}
      <Dates item={item} />
    </div>
  )
}

function ItemList({ groups, showProject }: { groups: { key: string; label: string; items: Item[] }[] | Group[]; showProject?: boolean }) {
  const items = useStore((state) => state.items)
  const { active } = useUi()
  const [closed, setClosed] = useState<Record<string, boolean>>({})
  const visible = groups.flatMap((group) => (closed[group.key] ? [] : group.items.map((item) => item.id)))
  const order = useRef(visible)
  order.current = visible

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (isTyping(event) || getUi().palette || event.ctrlKey || event.metaKey || event.altKey) return
      const step = event.key === 'j' || event.key === 'ArrowDown' ? 1 : event.key === 'k' || event.key === 'ArrowUp' ? -1 : 0
      const at = order.current.indexOf(getUi().active ?? '')
      if (step) {
        const next = at < 0 ? 0 : Math.max(0, Math.min(order.current.length - 1, at + step))
        setActive(order.current[next] ?? null)
        event.preventDefault()
      } else if (event.key === 'Enter' && at >= 0 && !(event.target as HTMLElement).closest('a, button')) {
        go(`/item/${order.current[at]}`)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  return groups.map((group) => (
    <section key={group.key}>
      <h2 className="group">
        <button aria-expanded={!closed[group.key]} onClick={() => setClosed({ ...closed, [group.key]: !closed[group.key] })}>
          <Icon name="chevron" /> {group.label} <span className="count">{group.items.length}</span>
        </button>
      </h2>
      {!closed[group.key] && group.items.map((item) => (
        <Row key={item.id} item={item} active={active === item.id} project={showProject && item.project_id ? items.get(item.project_id) : undefined} />
      ))}
    </section>
  ))
}

export const isTyping = (event: KeyboardEvent) => {
  const target = event.target as HTMLElement
  return target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)
}

function QuickAdd({ projectId }: { projectId: string | null }) {
  const [title, setTitle] = useState('')
  const [type, setType] = useState(lastType)
  const other = type === 'note' ? 'task' : 'note'
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (title.trim() && create({ type, title: title.trim(), project_id: projectId })) setTitle('')
  }
  return (
    <form className="quick-add" onSubmit={submit}>
      <button type="button" className="tick" onClick={() => { setType(other); rememberType(other) }} title={`Adding ${type}s. Click to add ${other}s.`} aria-label={`Adding ${type}s. Switch to ${other}s.`}><TypeIcon type={type} /></button>
      <input value={title} onChange={(event) => setTitle(event.target.value)} placeholder={`Add a ${type} and press Enter`} aria-label={`Add a ${type}`} maxLength={1000} />
    </form>
  )
}

function Page({ title, children }: { title: string; children: ReactNode }) {
  return (
    <>
      <header className="top"><h1 className="ellipsis">{title}</h1></header>
      <div className="scroll">{children}</div>
    </>
  )
}

function useItems(keep: (item: Item) => boolean, key: string) {
  const items = useStore((state) => state.items)
  return useMemo(() => [...items.values()].filter((item) => item.type !== 'project' && keep(item) && !isHidden(item, items)), [items, key])
}

export function Inbox() {
  const list = useItems((item) => !item.project_id, 'inbox')
  return (
    <Page title="Inbox">
      <QuickAdd projectId={null} />
      <ItemList groups={groupItems(list)} />
      {!list.length && <p className="empty">Nothing here. New items land in the Inbox until you move them to a project.</p>}
    </Page>
  )
}

export function AllItems() {
  const list = useItems(() => true, 'all')
  return (
    <Page title="All items">
      <ItemList groups={groupItems(list)} showProject />
      {!list.length && <p className="empty">No items yet. Press C to write your first one.</p>}
    </Page>
  )
}

export function Next() {
  const items = useStore((state) => state.items)
  const graph = useGraph()
  const groups = useMemo(() => nextTasks(items), [items, graph])
  return (
    <Page title="Next">
      <ItemList groups={groups} showProject />
      {!groups.length && <p className="empty">Nothing to do. Tasks show up here as soon as they are ready.</p>}
    </Page>
  )
}

export function ProjectHeader({ project, tab }: { project: Item; tab: Tab }) {
  const items = useStore((state) => state.items)
  const { done, total } = progress(project, items)
  const waiting = waitingFor(project)
  return (
    <header className="top">
      {tab !== 'list' && <><Link to={tab === 'timeline' ? '/overview/timeline' : '/overview'} className="crumb">Overview</Link><span className="muted">/</span></>}
      <h1 className="ellipsis">{titleOf(project)}</h1>
      <div className="tabs">
        <Link to={`/project/${project.id}`} current={tab === 'list'}>List</Link>
        <Link to={`/project/${project.id}/graph`} current={tab === 'graph'}>Graph</Link>
        <Link to={`/project/${project.id}/timeline`} current={tab === 'timeline'}>Timeline</Link>
      </div>
      {project.archived && <span className="tag">Archived</span>}
      <button className="chip" onClick={() => openPalette('status', project.id)}><ItemIconFor project={project} /> {STATUS_LABEL[project.status!]}</button>
      <Dates item={project} />
      {total > 0 && <span className="muted">{done} of {total} done</span>}
      <span className="waiting grow ellipsis" title={waiting ?? undefined}>{waiting}</span>
      {(project.archived || isClosed(project)) && <button className="button" onClick={() => toggleArchive(project)}><Icon name="archive" /> {project.archived ? 'Restore' : 'Archive'}</button>}
      <Link to={`/item/${project.id}`} className="button"><Icon name="page" /> Project page</Link>
    </header>
  )
}

export function Project({ project }: { project: Item }) {
  const items = useStore((state) => state.items)
  // Shown even when the project is archived, since you came here on purpose.
  const list = useMemo(() => [...items.values()].filter((item) => item.project_id === project.id && !item.deleted_at && !item.archived), [items, project.id])
  return (
    <>
      <ProjectHeader project={project} tab="list" />
      <div className="scroll">
        <QuickAdd projectId={project.id} />
        <ItemList groups={groupItems(list)} />
        {!list.length && <p className="empty">This project is empty. Add a note or task above.</p>}
      </div>
    </>
  )
}

const ItemIconFor = ({ project }: { project: Item }) => <ItemIcon item={{ ...project, type: 'task' }} />

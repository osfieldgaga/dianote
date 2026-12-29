import type { CSSProperties, MouseEvent, ReactNode } from 'react'
import { exportAll } from '../actions'
import { Icon, type IconName } from '../icons'
import { isHidden, projects, titleOf } from '../items'
import { go, useRoute } from '../router'
import { flush, pull, type SaveState, useStore } from '../store'
import { openPalette, togglePanel, useUi } from '../ui'

const SAVE_TEXT: Record<SaveState, string> = {
  saved: 'Saved',
  saving: 'Saving…',
  offline: 'No connection. Your changes are kept on this device.',
  'signed-out': 'Signed out. Reload to sign in. Your changes are kept.',
  error: 'Some changes could not be saved.',
}

interface LinkProps {
  to: string
  className?: string
  children?: ReactNode
  current?: boolean
  style?: CSSProperties
  title?: string
  /** For a second link to the same place, which the keyboard and screen readers can skip. */
  mouseOnly?: boolean
}

export function Link({ to, className, children, current, style, title, mouseOnly }: LinkProps) {
  const onClick = (event: MouseEvent) => {
    if (event.ctrlKey || event.metaKey || event.shiftKey) return
    event.preventDefault()
    go(to)
  }
  return (
    <a href={to} className={className} style={style} title={title} onClick={onClick} aria-current={current ? 'page' : undefined} aria-hidden={mouseOnly || undefined} tabIndex={mouseOnly ? -1 : undefined}>
      {children}
    </a>
  )
}

const SaveButton = ({ save }: { save: SaveState }) =>
  <button className={`save save-${save}`} onClick={() => void (save === 'signed-out' ? location.reload() : (flush(), pull()))}>{SAVE_TEXT[save]}</button>

/** Shows or hides a side panel. The cursor stays in the text. */
export function PanelButton({ panel }: { panel: 'sidebar' | 'details' }) {
  const open = useUi()[panel]
  const label = `${open ? 'Hide' : 'Show'} ${panel}`
  return (
    <button className="icon-button" onMouseDown={(event) => event.preventDefault()} onClick={() => togglePanel(panel)} title={`${label} (Ctrl ${panel === 'details' ? 'Shift ' : ''}\\)`} aria-label={label} aria-expanded={open}>
      <Icon name={panel} />
    </button>
  )
}

/** What is left of the sidebar when it is hidden: the way back, and any trouble with saving. */
export function HiddenSidebar() {
  const save = useStore((state) => state.save)
  return (
    <>
      <div className="show-sidebar"><PanelButton panel="sidebar" /></div>
      {save !== 'saved' && save !== 'saving' && <div className="save-trouble" role="status"><SaveButton save={save} /></div>}
    </>
  )
}

export function Sidebar() {
  const route = useRoute()
  const items = useStore((state) => state.items)
  const save = useStore((state) => state.save)
  const inbox = [...items.values()].filter((item) => item.type !== 'project' && !item.project_id && item.status !== 'done' && item.status !== 'cancelled' && item.status !== 'skipped' && !isHidden(item, items)).length
  const open = 'id' in route ? items.get(route.id) : undefined
  const section = open ? (open.type === 'project' ? open.id : (open.project_id ?? 'inbox')) : route.view
  const nav = (to: string, icon: IconName, label: string, key: string, count?: number) => (
    <Link to={to} className="nav" current={section === key}>
      <Icon name={icon} /> <span className="grow ellipsis">{label}</span> {!!count && <span className="count">{count}</span>}
    </Link>
  )
  return (
    <nav className="sidebar" aria-label="Main">
      <div className="sidebar-top">
        <strong className="grow">Dianote</strong>
        <button className="icon-button" onClick={() => openPalette('commands')} title="Search and commands (Ctrl K)" aria-label="Search and commands"><Icon name="search" /></button>
        <button className="icon-button" onClick={() => openPalette('create')} title="New item (C)" aria-label="New item"><Icon name="plus" /></button>
        <PanelButton panel="sidebar" />
      </div>
      {nav('/inbox', 'inbox', 'Inbox', 'inbox', inbox)}
      {nav('/next', 'next', 'Next', 'next')}
      {nav('/all', 'all', 'All items', 'all')}
      {nav('/overview', 'project', 'Overview', 'overview')}
      <h2>Projects</h2>
      <div className="project-links">
        {projects(items).map((project) => <div key={project.id}>{nav(`/project/${project.id}`, 'project', titleOf(project), project.id)}</div>)}
      </div>
      <div className="sidebar-foot">
        <button className="nav" onClick={() => void exportAll()}><Icon name="download" /> Export everything</button>
        <div className="sidebar-last">
          <div className="grow" role="status"><SaveButton save={save} /></div>
          <button className="icon-button" onClick={() => openPalette('shortcuts')} title="Keyboard shortcuts (?)" aria-label="Keyboard shortcuts"><kbd>?</kbd></button>
        </div>
      </div>
    </nav>
  )
}

import type { MouseEvent, ReactNode } from 'react'
import { exportAll } from '../actions'
import { Icon, type IconName } from '../icons'
import { isHidden, projects, titleOf } from '../items'
import { go, useRoute } from '../router'
import { flush, pull, type SaveState, useStore } from '../store'
import { openPalette } from '../ui'

const SAVE_TEXT: Record<SaveState, string> = {
  saved: 'Saved',
  saving: 'Saving…',
  offline: 'No connection. Your changes are kept on this device.',
  'signed-out': 'Signed out. Reload to sign in. Your changes are kept.',
  error: 'Some changes could not be saved.',
}

export function Link({ to, className, children, current }: { to: string; className?: string; children: ReactNode; current?: boolean }) {
  const onClick = (event: MouseEvent) => {
    if (event.ctrlKey || event.metaKey || event.shiftKey) return
    event.preventDefault()
    go(to)
  }
  return <a href={to} className={className} onClick={onClick} aria-current={current ? 'page' : undefined}>{children}</a>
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
        <div role="status"><button className={`save save-${save}`} onClick={() => void (save === 'signed-out' ? location.reload() : (flush(), pull()))}>{SAVE_TEXT[save]}</button></div>
      </div>
    </nav>
  )
}

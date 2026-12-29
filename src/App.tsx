import { useEffect } from 'react'
import { deleteItem, switchType, toggleMilestone } from './actions'
import { pathOf, titleOf } from './items'
import { go, useRoute } from './router'
import { dismissToast, getItem, undo, useStore } from './store'
import { getUi, openPalette, setActive, togglePanel, useUi } from './ui'
import { lazy, Suspense } from 'react'
import { ItemPage } from './views/ItemPage'
import { Ask } from './views/Ask'
import { AllItems, Inbox, isTyping, Next, Project, ProjectHeader } from './views/Lists'
import { Palette } from './views/Palette'
import { HiddenSidebar, Link, Sidebar } from './views/Sidebar'

function useShortcuts() {
  useEffect(() => {
    let afterG = 0
    const onKey = (event: KeyboardEvent) => {
      const command = event.ctrlKey || event.metaKey
      if (command && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        return openPalette('commands')
      }
      if (command && !event.altKey && (event.key === '\\' || event.code === 'Backslash')) {
        event.preventDefault()
        return togglePanel(event.shiftKey ? 'details' : 'sidebar')
      }
      if (getUi().palette || getUi().question || isTyping(event)) return
      if (command && !event.shiftKey && event.key.toLowerCase() === 'z') {
        event.preventDefault()
        return undo()
      }
      if (command || event.altKey) return
      const id = getUi().active
      const item = id ? getItem(id) : undefined
      const key = event.key.toLowerCase()
      if (afterG && Date.now() - afterG < 1000) {
        afterG = 0
        if (key === 'i') return go('/inbox')
        if (key === 'a') return go('/all')
        if (key === 'n') return go('/next')
        if (key === 'o') return go('/overview')
      }
      if (key === 'g') return void (afterG = Date.now())
      const run = (action: () => void) => {
        event.preventDefault()
        action()
      }
      if (key === '?') return run(() => openPalette('shortcuts'))
      if (key === 'c') return run(() => openPalette('create'))
      if (!item || item.deleted_at) return
      if (key === 's' && item.type !== 'note') run(() => openPalette('status', item.id))
      else if (key === 'd' && item.type !== 'note') run(() => openPalette(event.shiftKey ? 'start' : 'due', item.id))
      else if (key === 'm' && event.shiftKey) run(() => toggleMilestone(item))
      else if (key === 'm' && item.type !== 'project') run(() => openPalette('project', item.id))
      else if (key === 't' && item.type !== 'project') run(() => switchType(item))
      else if (key === 'b' && item.type !== 'note') run(() => openPalette('before', item.id))
      else if (key === 'a' && item.type !== 'note') run(() => openPalette('after', item.id))
      else if (key === 'r') run(() => openPalette('related', item.id))
      // On a project's own list, nothing is highlighted yet, so do not delete the whole project.
      else if (key === 'delete' && !location.pathname.startsWith(`/project/${item.id}`)) run(() => void deleteItem(item))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
}

const TITLES: Record<string, string> = { inbox: 'Inbox', next: 'Next', all: 'All items', overview: 'Overview' }

/** Loaded when first opened, so notes start faster. */
const GraphView = lazy(() => import('./graph/GraphView').then((module) => ({ default: module.GraphView })))

const Timeline = lazy(() => import('./timeline/Timeline').then((module) => ({ default: module.Timeline })))

function Main() {
  const route = useRoute()
  const id = 'id' in route ? route.id : ''
  const item = useStore((state) => (id ? state.items.get(id) : undefined))
  const isProjectList = route.view === 'project' && item?.type === 'project'
  const tab = 'tab' in route ? route.tab : 'list'
  // The timeline is only for looking, so shortcuts change nothing there.
  useEffect(() => { setActive(tab === 'timeline' ? null : id || null) }, [route.view, id, tab])
  useEffect(() => {
    document.title = `${item ? titleOf(item) : TITLES[route.view]} · Dianote`
  }, [item, route.view])

  if (route.view === 'inbox') return <Inbox />
  if (route.view === 'next') return <Next />
  if (route.view === 'all') return <AllItems />
  if (route.view === 'overview') {
    return (
      <>
        <header className="top">
          <h1>Overview</h1>
          <div className="tabs">
            <Link to="/overview" current={tab === 'graph'}>Graph</Link>
            <Link to="/overview/timeline" current={tab === 'timeline'}>Timeline</Link>
          </div>
        </header>
        <Suspense fallback={<div className="graph" />}>{tab === 'timeline' ? <Timeline projectId={null} /> : <GraphView projectId={null} />}</Suspense>
      </>
    )
  }
  if (!item || item.deleted_at) return <p className="empty">This item does not exist, or was deleted.</p>
  if (isProjectList && tab !== 'list') {
    return <><ProjectHeader project={item} tab={tab} /><Suspense fallback={<div className="graph" />}>{tab === 'timeline' ? <Timeline key={item.id} projectId={item.id} /> : <GraphView projectId={item.id} />}</Suspense></>
  }
  return isProjectList ? <Project project={item} /> : <ItemPage key={item.id} item={item} />
}

function ToastMessage() {
  const toast = useStore((state) => state.toast)
  return (
    <div className="toasts" role="status">
      {toast && <div className="toast">{toast.text}{toast.undo && <button onClick={() => { dismissToast(); undo() }}>Undo</button>}
        {toast.open?.slice(0, 3).map((item) => <button key={item.id} className="ellipsis" onClick={() => { dismissToast(); go(pathOf(item)) }}>{titleOf(item)}</button>)}
        {toast.open && toast.open.length > 3 && <span>and {toast.open.length - 3} more</span>}
      </div>}
    </div>
  )
}

export function App() {
  const loaded = useStore((state) => state.loaded)
  const save = useStore((state) => state.save)
  const { sidebar } = useUi()
  useShortcuts()
  if (!loaded) return <p className="empty">{save === 'offline' ? 'Cannot reach the server. Trying again…' : save === 'signed-out' ? 'You are signed out. Reload to sign in.' : ''}</p>
  return (
    <div className={`app ${sidebar ? '' : 'no-sidebar'}`}>
      {sidebar && <Sidebar />}
      <main>{!sidebar && <HiddenSidebar />}<Main /></main>
      <Palette />
      <Ask />
      <ToastMessage />
    </div>
  )
}

import { useSyncExternalStore } from 'react'

const listeners = new Set<() => void>()
const notify = () => listeners.forEach((listener) => listener())
window.addEventListener('popstate', notify)

export function go(path: string, replace = false) {
  if (path === location.pathname) return
  history[replace ? 'replaceState' : 'pushState'](null, '', path)
  notify()
}

export type Tab = 'list' | 'graph' | 'timeline'
export type Route =
  | { view: 'inbox' | 'next' | 'all' }
  | { view: 'overview'; tab: Tab }
  | { view: 'project'; id: string; tab: Tab }
  | { view: 'item'; id: string }

export function parseRoute(path: string): Route {
  const [, view, id, tab] = path.split('/')
  if (view === 'project' && id) return { view, id, tab: tab === 'graph' || tab === 'timeline' ? tab : 'list' }
  if (view === 'item' && id) return { view, id }
  if (view === 'overview') return { view, tab: id === 'timeline' ? id : 'graph' }
  return { view: view === 'all' || view === 'next' ? view : 'inbox' }
}

export function useRoute(): Route {
  return parseRoute(useSyncExternalStore((l) => (listeners.add(l), () => listeners.delete(l)), () => location.pathname))
}

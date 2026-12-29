import { useSyncExternalStore } from 'react'

const listeners = new Set<() => void>()
const notify = () => listeners.forEach((listener) => listener())
window.addEventListener('popstate', notify)

export function go(path: string, replace = false) {
  if (path === location.pathname) return
  history[replace ? 'replaceState' : 'pushState'](null, '', path)
  notify()
}

export type Route = { view: 'inbox' | 'next' | 'all' | 'overview' } | { view: 'project' | 'item'; id: string; graph?: boolean }

export function parseRoute(path: string): Route {
  const [, view, id, tab] = path.split('/')
  if (view === 'project' && id) return { view, id, graph: tab === 'graph' }
  if (view === 'item' && id) return { view, id }
  return { view: view === 'all' || view === 'next' || view === 'overview' ? view : 'inbox' }
}

export function useRoute(): Route {
  return parseRoute(useSyncExternalStore((l) => (listeners.add(l), () => listeners.delete(l)), () => location.pathname))
}

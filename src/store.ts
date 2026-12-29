import { useSyncExternalStore } from 'react'
import { Graph } from '../shared/graph'
import {
  applyJunctionPatch, applyLinkPatch, applyPatch, ChangeError,
  type Change, type ChangeResult, type Conflict, type Item, type ItemPatch, type Junction, type Link, type Op, type SyncResponse,
} from '../shared/items'

/**
 * Every item lives in memory, so opening and typing never wait for the network.
 * Changes show at once, are kept in localStorage until the server has them,
 * and are sent in the background.
 */

type Pending = Change & {
  /** Set when the server refused the change. It is kept, but not resent. */
  error?: string
}

export interface Toast {
  id: number
  text: string
  undo?: boolean
  /** Shown as buttons that open these items. */
  open?: Item[]
}

export type SaveState = 'saved' | 'saving' | 'offline' | 'signed-out' | 'error'

/** Everything that is synced, by kind. */
interface Data {
  items: Map<string, Item>
  links: Map<string, Link>
  junctions: Map<string, Junction>
}

interface State extends Data {
  loaded: boolean
  conflicts: Conflict[]
  save: SaveState
  toast: Toast | null
}

const SAVE_DELAY = 500
const POLL_EVERY = 15_000
const RETRY_AFTER = 5_000
const PREFIX = 'dianote.pending.'

let state: State = { loaded: false, items: new Map(), links: new Map(), junctions: new Map(), conflicts: [], save: 'saved', toast: null }
const listeners = new Set<() => void>()

/** What the server last told us, without unsaved changes on top. */
const server: Data = { items: new Map(), links: new Map(), junctions: new Map() }
const pending = new Map<string, Pending>()
const inFlight = new Map<string, Pending>()
let seq = 0
const client = crypto.randomUUID()

function set(next: Partial<State>) {
  state = { ...state, ...next }
  listeners.forEach((listener) => listener())
}

export function useStore<T>(select: (state: State) => T): T {
  return useSyncExternalStore(
    (listener) => (listeners.add(listener), () => listeners.delete(listener)),
    () => select(state),
  )
}
export const getState = () => state
export const getItem = (id: string) => state.items.get(id)

let graph: { from: Data; value: Graph } | null = null
function graphOf(data: Data): Graph {
  if (!graph || graph.from.items !== data.items || graph.from.links !== data.links || graph.from.junctions !== data.junctions) {
    const { items, links, junctions } = data
    graph = { from: { items, links, junctions }, value: new Graph(items, links.values(), junctions) }
  }
  return graph.value
}
/** Ready, blocked and allowed links, worked out from what is on screen now. */
export const getGraph = () => graphOf(state)
export const useGraph = () => useStore(graphOf)

/** Applies one change to `data`, in place. */
function applyOp(data: Data, op: Op, now: string) {
  if (op.of === 'link') data.links.set(op.id, applyLinkPatch(data.links.get(op.id) ?? null, op.id, op.set, now))
  else if (op.of === 'junction') data.junctions.set(op.id, applyJunctionPatch(data.junctions.get(op.id) ?? null, op.id, op.set, now))
  else data.items.set(op.id, applyPatch(data.items.get(op.id) ?? null, op.id, op.set, now))
}
const copyOf = (data: Data): Data => ({ items: new Map(data.items), links: new Map(data.links), junctions: new Map(data.junctions) })

/** The open editor hands over text it is still holding before anything is sent or received. */
const editors = new Set<() => void>()
export function onBeforeSync(commit: () => void) {
  editors.add(commit)
  return () => void editors.delete(commit)
}
const commitEditors = () => editors.forEach((commit) => commit())

// ------------------------------------------------------- unsaved changes

function persist() {
  try {
    const all = [...inFlight.values(), ...pending.values()]
    if (all.length) localStorage.setItem(PREFIX + client, JSON.stringify(all))
    else localStorage.removeItem(PREFIX + client)
  } catch {
    // Storage is full or blocked. The change is still in memory and being sent.
  }
}

/** Picks up changes left by tabs that closed before they could save. */
async function adoptLeftovers() {
  // Held for as long as this tab is open, so other tabs leave its changes alone.
  void navigator.locks.request(PREFIX + client, () => new Promise(() => {}))
  for (const key of Object.keys(localStorage).filter((key) => key.startsWith(PREFIX) && key !== PREFIX + client)) {
    await navigator.locks.request(key, { ifAvailable: true }, async (lock) => {
      const saved = lock && localStorage.getItem(key)
      if (!saved) return
      try {
        for (const change of JSON.parse(saved) as Pending[]) merge(pending, { ...change, error: undefined })
      } catch {
        return
      }
      persist()
      localStorage.removeItem(key)
    })
  }
}

function merge(target: Map<string, Pending>, change: Pending) {
  const before = target.get(change.id)
  if (!before) return void target.set(change.id, { ...change })
  const { error: _, ...rest } = before
  const hasBody = (c: Pending) => !c.of && c.set && 'body' in c.set
  target.set(change.id, {
    ...rest,
    set: { ...before.set, ...change.set },
    // A body keeps the version it was first based on.
    ...(!hasBody(before) && hasBody(change) ? { bodyRev: change.bodyRev, client: change.client } : {}),
  } as Pending)
}

const KINDS = ['items', 'links', 'junctions'] as const

/** Rebuilds these from the server's version, with unsaved changes on top. */
function refresh(ids: Iterable<string>) {
  const next = copyOf(state)
  for (const id of ids) {
    for (const kind of KINDS) {
      const known = server[kind].get(id)
      if (known) (next[kind] as Map<string, unknown>).set(id, known)
      else next[kind].delete(id)
    }
    for (const change of [inFlight.get(id), pending.get(id)]) {
      if (!change) continue
      try {
        applyOp(next, change, next.items.get(id)?.updated_at ?? new Date().toISOString())
      } catch {
        // The server will refuse it too, and say why.
      }
    }
  }
  setData(next)
}

/** Keeps the old map when nothing in it changed, so less has to be redrawn. */
function setData(next: Data, extra: Partial<State> = {}) {
  const kept: Partial<Data> = {}
  for (const kind of KINDS) {
    const [a, b] = [state[kind] as Map<string, unknown>, next[kind] as Map<string, unknown>]
    const same = a.size === b.size && [...b].every(([id, value]) => a.get(id) === value)
    if (!same) (kept as Record<string, unknown>)[kind] = b
  }
  set({ ...kept, ...extra })
}

// -------------------------------------------------------------- changing

/** Items before what depends on them, and removed links before new ones. */
function rank(op: Op) {
  if (op.of === 'link') return op.set.deleted ? 3 : 4
  if (op.of === 'junction') return 2
  return op.set.type === 'project' || state.items.get(op.id)?.type === 'project' ? 0 : 1
}

let saveTimer: ReturnType<typeof setTimeout> | undefined

function schedule(delay = SAVE_DELAY) {
  clearTimeout(saveTimer)
  saveTimer = setTimeout(() => void flush(), delay)
}

/** Shows changes at once and saves them soon after. Returns false if refused, and then none are made. */
function write(changes: Op[]): boolean {
  const next = copyOf(state)
  const now = new Date().toISOString()
  try {
    for (const change of changes) {
      const link = change.of === 'link' ? change : null
      applyOp(next, change, now)
      const made = link && next.links.get(link.id)!
      if (made && !made.deleted_at) {
        const reason = new Graph(next.items, next.links.values(), next.junctions).refuse(made)
        if (reason) throw new ChangeError(reason)
      }
    }
  } catch (error) {
    if (!(error instanceof ChangeError)) throw error
    toast(error.message)
    return false
  }
  for (const change of changes) merge(pending, { ...change, bodyRev: state.items.get(change.id)?.body_rev ?? 0, client })
  persist()
  setData(next, { save: state.save === 'offline' || state.save === 'signed-out' ? state.save : 'saving' })
  schedule()
  return true
}

/** Saves text while typing. The editor has its own undo. */
export function saveText(id: string, text: { title?: string; body?: string }) {
  if (state.items.get(id)?.deleted_at) return
  write([{ id, set: text }])
}

type Undo = { label: string; changes: Op[] }
const undoStack: Undo[] = []

function record(changes: Op[]): Op[] {
  const before = changes.map((change): Op => {
    const { id, of } = change
    const known = (of === 'link' ? state.links : of === 'junction' ? state.junctions : state.items).get(id)
    if (!known) return { of, id, set: { deleted: true } }
    const old: Record<string, unknown> = {}
    for (const key of Object.keys(change.set)) {
      old[key] = key === 'deleted' ? !!known.deleted_at : (known as unknown as Record<string, unknown>)[key]
    }
    // Turning a task into a note drops its status, so remember it.
    if ('type' in change.set) old.status = (known as Item).status
    return { of, id, set: old } as Op
  })
  // Put things back in the opposite order, so items exist before their links.
  return before.reverse().sort((a, b) => rank(a) - rank(b))
}

/** Makes changes that can be undone together. */
export function change(changes: Op[], label: string, announce = false): boolean {
  const before = record(changes)
  if (!write(changes)) return false
  undoStack.push({ label, changes: before })
  if (undoStack.length > 100) undoStack.shift()
  if (announce) toast(label, { undo: true })
  return true
}

/** Saves where boxes were placed automatically. Not worth an undo step. */
export const saveQuietly = (changes: Op[]) => void (changes.length && write(changes))

export function undo() {
  const last = undoStack.pop()
  if (!last) return toast('Nothing to undo')
  if (write(last.changes)) toast(`Undid: ${last.label}`)
}

export function create(set: ItemPatch & { type: Item['type'] }): string {
  const id = crypto.randomUUID()
  const label = `Created ${set.title ? `“${set.title}”` : `a ${set.type}`}`
  return change([{ id, set }], label) ? id : ''
}

let toastId = 0
export function toast(text: string, options: Pick<Toast, 'undo' | 'open'> = {}) {
  const id = ++toastId
  set({ toast: { id, text, ...options } })
  setTimeout(() => state.toast?.id === id && set({ toast: null }), options.undo || options.open ? 8000 : 4000)
}
export const dismissToast = () => set({ toast: null })

// --------------------------------------------------------------- syncing

class SignedOut extends Error {}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  // An expired login answers with a redirect to a sign-in page.
  const response = await fetch(path, { redirect: 'manual', ...init })
  if (response.type === 'opaqueredirect' || response.status === 401 || response.status === 403) throw new SignedOut('You are signed out.')
  const data = (await response.json().catch(() => null)) as (T & { error?: string }) | null
  if (!response.ok || !data) throw new Error(data?.error ?? 'The server did not answer.')
  return data
}

function failed(error: unknown) {
  set({ save: error instanceof SignedOut ? 'signed-out' : 'offline' })
}

/** Typing has begun, so what is on screen is not saved any more. */
export function markUnsaved() {
  if (state.save === 'saved') set({ save: 'saving' })
}

export function settle() {
  const waiting = [...pending.values()]
  const save = waiting.some((change) => change.error) ? 'error' : waiting.length || inFlight.size ? 'saving' : 'saved'
  if (save !== state.save) set({ save })
}

let flushing: Promise<void> | null = null

/** Sends everything unsaved. Resolves when nothing more can be sent. */
export function flush(): Promise<void> {
  commitEditors()
  clearTimeout(saveTimer)
  flushing ??= send().finally(() => (flushing = null))
  return flushing
}

async function send() {
  for (;;) {
    const batch = [...pending.values()]
      .filter((change) => !change.error)
      .sort((a, b) => rank(a) - rank(b))
      .slice(0, 50)
    if (!batch.length) break
    for (const change of batch) {
      pending.delete(change.id)
      inFlight.set(change.id, change)
    }
    const body = JSON.stringify({ changes: batch })
    try {
      const { results } = await api<{ results: ChangeResult[] }>('/api/changes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        // Lets a small save finish even if the tab is closing.
        keepalive: body.length < 20_000,
      })
      let conflict = false
      for (const [i, result] of results.entries()) {
        const sent = batch[i]
        inFlight.delete(sent.id)
        if ('error' in result) {
          toast(`Not saved: ${result.error}`)
          // A refused link holds no writing, so show what the server has instead.
          if (sent.of) {
            pending.delete(sent.id)
            continue
          }
          merge(pending, sent)
          // Newer typing on top of a refused change gets one more try.
          const again = pending.get(sent.id)!
          pending.set(sent.id, { ...again, error: result.error })
          continue
        }
        if ('link' in result) accept('links', result.link)
        else if ('junction' in result) accept('junctions', result.junction)
        else {
          accept('items', result.item)
          conflict ||= result.conflict
          const newer = pending.get(sent.id)
          if (newer) newer.bodyRev = result.item.body_rev
        }
      }
      persist()
      refresh(batch.map((change) => change.id))
      if (conflict) void pull()
    } catch (error) {
      // Put the changes back underneath anything typed since.
      for (const sent of batch) {
        inFlight.delete(sent.id)
        const newer = pending.get(sent.id)
        pending.set(sent.id, sent)
        if (newer) merge(pending, newer)
      }
      persist()
      failed(error)
      schedule(RETRY_AFTER)
      return
    }
  }
  settle()
}

function accept(kind: (typeof KINDS)[number], row: { id: string; rev?: number; seq?: number }) {
  const map = server[kind] as Map<string, { rev?: number; seq?: number }>
  const version = (value: { rev?: number; seq?: number }) => value.rev ?? value.seq ?? 0
  const known = map.get(row.id)
  if (!known || version(row) >= version(known)) map.set(row.id, row)
}

let pulling: Promise<void> | null = null

export function pull(): Promise<void> {
  pulling ??= (async () => {
    try {
      const response = await api<SyncResponse>(`/api/sync?since=${seq}`)
      commitEditors()
      seq = response.seq
      response.items.forEach((row) => accept('items', row))
      response.links.forEach((row) => accept('links', row))
      response.junctions.forEach((row) => accept('junctions', row))
      const changed = [...response.items, ...response.links, ...response.junctions]
      if (changed.length) refresh(changed.map((row) => row.id))
      const same = JSON.stringify(response.conflicts) === JSON.stringify(state.conflicts)
      if (!same) set({ conflicts: response.conflicts })
      if (!state.loaded) {
        refresh(pending.keys())
        set({ loaded: true })
      }
      if (state.save === 'offline' || state.save === 'signed-out') {
        settle()
        void flush()
      }
    } catch (error) {
      failed(error)
    } finally {
      pulling = null
    }
  })()
  return pulling
}

export async function removeConflict(id: string) {
  try {
    await api(`/api/conflicts/${id}`, { method: 'DELETE' })
    set({ conflicts: state.conflicts.filter((conflict) => conflict.id !== id) })
  } catch (error) {
    toast((error as Error).message)
  }
}

let started = false
export async function start() {
  if (started) return
  started = true
  await adoptLeftovers()
  await pull()
  if (pending.size) schedule(0)

  const visit = () => {
    if (document.visibilityState === 'visible') void pull()
    else void flush()
  }
  document.addEventListener('visibilitychange', visit)
  window.addEventListener('pagehide', () => void flush())
  window.addEventListener('focus', visit)
  window.addEventListener('online', visit)
  setInterval(() => document.visibilityState === 'visible' && void pull(), POLL_EVERY)
}

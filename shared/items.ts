import { isIsoDate } from './dates'

export const TYPES = ['note', 'task', 'project'] as const
export const STATUSES = ['todo', 'doing', 'done', 'skipped', 'cancelled'] as const
export type ItemType = (typeof TYPES)[number]
export type Status = (typeof STATUSES)[number]

export interface Item {
  id: string
  type: ItemType
  title: string
  body: string
  status: Status | null
  start_date: string | null
  due_date: string | null
  project_id: string | null
  x: number | null
  y: number | null
  archived: boolean
  /** Only means something for tasks. A task turned into a note keeps it, in case it is turned back. */
  milestone: boolean
  created_at: string
  updated_at: string
  completed_at: string | null
  deleted_at: string | null
  rev: number
  body_rev: number
}

export interface Link {
  id: string
  from_id: string
  to_id: string
  kind: 'then' | 'related'
  created_at: string
  deleted_at: string | null
  seq: number
}

export interface Junction {
  id: string
  project_id: string | null
  x: number | null
  y: number | null
  created_at: string
  deleted_at: string | null
  seq: number
}

export interface LinkPatch {
  from_id?: string
  to_id?: string
  kind?: Link['kind']
  deleted?: boolean
}

export interface JunctionPatch {
  project_id?: string | null
  x?: number | null
  y?: number | null
  deleted?: boolean
}

/** What a device may change. Everything else is worked out from it. */
export interface ItemPatch {
  type?: ItemType
  title?: string
  body?: string
  status?: Status | null
  start_date?: string | null
  due_date?: string | null
  project_id?: string | null
  x?: number | null
  y?: number | null
  archived?: boolean
  milestone?: boolean
  deleted?: boolean
}

/** One change to an item, a link or a junction. Leaving out `of` means an item. */
export type Op = { of?: 'item'; id: string; set: ItemPatch } | { of: 'link'; id: string; set: LinkPatch } | { of: 'junction'; id: string; set: JunctionPatch }

export type Change = Op & {
  /** body_rev that a changed body was based on, to notice conflicts. */
  bodyRev: number
  client: string
}

export type ChangeResult =
  | { id: string; item: Item; conflict: boolean }
  | { id: string; link: Link }
  | { id: string; junction: Junction }
  | { id: string; error: string }

export interface Conflict {
  id: string
  item_id: string
  body: string
  created_at: string
}

export interface SyncResponse {
  seq: number
  items: Item[]
  links: Link[]
  junctions: Junction[]
  conflicts: Conflict[]
}

export interface Attachment {
  id: string
  item_id: string
  file_name: string
  file_type: string
  size: number
  created_at: string
}

export const MAX_FILE_BYTES = 25 * 1024 * 1024
export const MAX_TITLE = 1000
/** D1 allows 2 MB for a whole row. */
export const MAX_BODY_BYTES = 1_500_000

export class ChangeError extends Error {}

const refuse = (message: string): never => {
  throw new ChangeError(message)
}

const nullableNumber = (value: unknown) => value === null || (typeof value === 'number' && Number.isFinite(value))
const nullableDate = (value: unknown) => value === null || isIsoDate(value)

const checks: Record<keyof ItemPatch, (value: unknown) => boolean> = {
  type: (v) => TYPES.includes(v as ItemType),
  title: (v) => typeof v === 'string' && v.length <= MAX_TITLE,
  body: (v) => typeof v === 'string' && (v.length < MAX_BODY_BYTES / 3 || new TextEncoder().encode(v).length <= MAX_BODY_BYTES),
  status: (v) => v === null || STATUSES.includes(v as Status),
  start_date: nullableDate,
  due_date: nullableDate,
  project_id: (v) => v === null || (typeof v === 'string' && v.length > 0),
  x: nullableNumber,
  y: nullableNumber,
  archived: (v) => typeof v === 'boolean',
  milestone: (v) => typeof v === 'boolean',
  deleted: (v) => typeof v === 'boolean',
}

/**
 * Applies a change to an item, or creates it when there is none. The browser
 * and the server both use this, so they always agree on the result.
 */
export function applyPatch(existing: Item | null, id: string, patch: ItemPatch, now: string): Item {
  for (const [key, value] of Object.entries(patch)) {
    const check = Object.hasOwn(checks, key) ? checks[key as keyof ItemPatch] : null
    if (!check) refuse(`Unknown property: ${key}`)
    else if (!check(value)) refuse(key === 'body' ? 'This note is too long to save.' : `Invalid ${key.replace('_', ' ')}.`)
  }
  if (!existing && !patch.type) refuse('This item no longer exists.')

  const { deleted, ...fields } = patch
  const next: Item = {
    ...(existing ?? {
      id, type: 'note', title: '', body: '', status: null, start_date: null, due_date: null, project_id: null,
      x: null, y: null, archived: false, milestone: false, created_at: now, updated_at: now, completed_at: null, deleted_at: null,
      rev: 0, body_rev: 0,
    }),
    ...fields,
    updated_at: now,
  }

  // Moving a box on a graph is not a change to what it says.
  if (existing && Object.keys(patch).every((key) => key === 'x' || key === 'y')) next.updated_at = existing.updated_at

  if (existing && existing.type !== next.type && (existing.type === 'project' || next.type === 'project')) {
    refuse('Only notes and tasks can change into each other.')
  }
  if (next.type === 'note') next.status = null
  else next.status ??= 'todo'
  if (next.type === 'project') {
    next.project_id = null
    next.milestone = false
  }
  if (next.project_id === id) refuse('An item cannot be inside itself.')
  if (next.start_date && next.due_date && next.due_date < next.start_date) {
    refuse('The due date cannot be before the start date.')
  }

  if (next.status !== 'done') next.completed_at = null
  else if (existing?.status !== 'done') next.completed_at = now

  if (deleted !== undefined) next.deleted_at = deleted ? (existing?.deleted_at ?? now) : null
  // Text written on one device wins over a delete on another.
  else if (patch.body !== undefined || patch.title !== undefined) next.deleted_at = null

  return next
}

const isId = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{8,64}$/.test(value)

export function applyLinkPatch(existing: Link | null, id: string, patch: LinkPatch, now: string): Link {
  const { from_id = existing?.from_id, to_id = existing?.to_id, kind = existing?.kind, deleted, ...unknown } = patch
  if (Object.keys(unknown).length) refuse('Unknown property.')
  if (!isId(from_id) || !isId(to_id) || (kind !== 'then' && kind !== 'related')) return refuse('Invalid link.')
  if (from_id === to_id) refuse('An item cannot be linked to itself.')
  if (deleted !== undefined && typeof deleted !== 'boolean') refuse('Invalid link.')
  // Related links have no direction, so each pair is always written one way round.
  const swap = kind === 'related' && from_id > to_id
  return {
    id,
    from_id: swap ? to_id : from_id,
    to_id: swap ? from_id : to_id,
    kind,
    created_at: existing?.created_at ?? now,
    deleted_at: deleted === undefined ? (existing?.deleted_at ?? null) : deleted ? (existing?.deleted_at ?? now) : null,
    seq: existing?.seq ?? 0,
  }
}

export function applyJunctionPatch(existing: Junction | null, id: string, patch: JunctionPatch, now: string): Junction {
  const { project_id = existing?.project_id ?? null, x = existing?.x ?? null, y = existing?.y ?? null, deleted, ...unknown } = patch
  if (Object.keys(unknown).length) refuse('Unknown property.')
  if ((project_id !== null && !isId(project_id)) || !nullableNumber(x) || !nullableNumber(y)) refuse('Invalid junction.')
  if (deleted !== undefined && typeof deleted !== 'boolean') refuse('Invalid junction.')
  if (existing && existing.project_id !== project_id) refuse('A junction stays on its graph.')
  return {
    id, project_id, x, y,
    created_at: existing?.created_at ?? now,
    deleted_at: deleted === undefined ? (existing?.deleted_at ?? null) : deleted ? (existing?.deleted_at ?? now) : null,
    seq: existing?.seq ?? 0,
  }
}

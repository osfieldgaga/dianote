/** Compares a tracker, a project and what both said at the last sync. Reads and writes nothing. */

export const FIELDS = ['title', 'status', 'due', 'after', 'start', 'milestone', 'notes'] as const
export type Field = (typeof FIELDS)[number]
/** Everything is text, and empty means none. `after` is a list such as "T1, T2". */
export type Fields = Record<Field, string>
export type Side = 'sheet' | 'dianote'
/** For "T4.status" a side or a new value, for a task gone from one side "delete" or "restore", and "*" for every field not named. */
export type Decisions = Record<string, Side | 'delete' | 'restore' | { value: string }>

export interface Question {
  key: string
  title: string
  /** Set when a task is gone from this side. */
  goneFrom?: Side
  sheet?: string
  dianote?: string
}

export interface Merged {
  /** What both sides should say. A field that is left out stays as it is on each side. */
  rows: Record<string, Partial<Fields>>
  remove: { sheet: string[]; dianote: string[] }
  questions: Question[]
  /** What both sides agree on now, to compare with next time. */
  base: Record<string, Partial<Fields>>
}

export interface Input {
  sheet: Record<string, Fields>
  dianote: Record<string, Fields>
  base: Record<string, Partial<Fields>>
  decisions?: Decisions
  /** "T4" or "T4.due": left alone, because something is wrong with it. */
  skip?: ReadonlySet<string>
}

const number = (id: string) => Number(id.slice(1))
export const ids = (text: string) => [...new Set(text.toUpperCase().split(/[\s,;]+/).filter(Boolean))]
export const listOf = (list: Iterable<string>) => [...new Set(list)].sort((a, b) => number(a) - number(b)).join(', ')

export function merge({ sheet, dianote, base, decisions = {}, skip = new Set() }: Input): Merged {
  const out: Merged = { rows: {}, remove: { sheet: [], dianote: [] }, questions: [], base: {} }
  const gone = new Set<string>()

  for (const id of new Set([...Object.keys(base), ...Object.keys(sheet), ...Object.keys(dianote)])) {
    const [s, d, b] = [sheet[id], dianote[id], base[id]]
    if (skip.has(id)) {
      if (b) out.base[id] = b
      continue
    }
    if (!s && !d) {
      gone.add(id)
      continue
    }
    if (!s || !d) {
      if (!b) {
        out.rows[id] = { ...(s ?? d) }
        continue
      }
      out.base[id] = b
      const choice = decisions[id]
      if (choice === 'restore') out.rows[id] = { ...(s ?? d) }
      else if (choice === 'delete') {
        gone.add(id)
        out.remove[s ? 'sheet' : 'dianote'].push(id)
      } else out.questions.push({ key: id, title: (s ?? d).title, goneFrom: s ? 'dianote' : 'sheet' })
      continue
    }
    const row: Partial<Fields> = (out.rows[id] = {})
    const agreed: Partial<Fields> = (out.base[id] = { ...b })
    for (const field of FIELDS) {
      const key = `${id}.${field}`
      if (skip.has(key)) continue
      if (s[field] === d[field]) agreed[field] = row[field] = s[field]
      else if (b?.[field] === s[field]) row[field] = d[field]
      else if (b?.[field] === d[field]) row[field] = s[field]
      else {
        const choice = decisions[key] ?? decisions['*']
        if (choice === 'sheet') row[field] = s[field]
        else if (choice === 'dianote') row[field] = d[field]
        else if (choice && typeof choice === 'object') row[field] = choice.value
        else out.questions.push({ key, title: d.title, sheet: s[field], dianote: d[field] })
      }
    }
  }
  // Nothing can come after a task that is gone.
  for (const row of Object.values(out.rows)) if (row.after) row.after = listOf(ids(row.after).filter((id) => !gone.has(id)))
  return out
}

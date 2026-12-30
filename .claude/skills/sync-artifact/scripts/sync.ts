/**
 * Links a tracker (a Claude Sheet) to a project, and works out what to change on each side.
 * It talks to the running app. Only Claude can reach the Sheet, so this prints the edits for it.
 * See SKILL.md for the order of the steps.
 */
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { isIsoDate } from '../../../../shared/dates.ts'
import { Graph } from '../../../../shared/graph.ts'
import { type Decisions, type Field, FIELDS, type Fields, ids, listOf, merge, type Merged } from './merge.ts'

const ROOT = resolve(import.meta.dirname, '../../../..')
const BASE = process.env.DIANOTE_URL ?? 'http://localhost:5180'
// Not part of the repository: links and notes are private.
const FOLDER = resolve(ROOT, process.env.DIANOTE_STATE ?? 'local-data', 'links')
const USAGE = `Usage: sync.ts projects
       sync.ts links
       sync.ts link <Sheet URL> <project ID, or new:Name>
       sync.ts unlink <project>
       sync.ts plan <project> <export.xlsx> <revision> [decisions.json]
       sync.ts apply <project> [--sheet-written]`

const HEADERS: Record<'id' | Field, string> = { id: 'ID', title: 'Task', status: 'Status', due: 'Due', after: 'After', start: 'Start', milestone: 'Milestone', notes: 'Notes' }
const STATUS = { todo: 'To do', doing: 'Doing', done: 'Done', skipped: 'Skipped', cancelled: 'Cancelled' } as Record<string, string>
/** A cell holds 32,767 bytes. */
const MAX_NOTES = 32_000
/** What one update to a Sheet may hold, with room to spare. */
const MAX_EDITS = 50
const MAX_CELLS = 2_000

interface State {
  url: string
  project: string
  server: string
  /** Which Dianote item each ID stands for. IDs of deleted tasks are kept, so none is used twice. */
  ids: Record<string, string>
  base: Record<string, Partial<Fields>>
  synced: string | null
}
interface Op { of: 'item' | 'link'; id: string; set: Record<string, unknown>; bodyRev?: number }
interface Plan { made: string; ids: Record<string, string>; items: Op[]; after: Record<string, string>; seen: Record<string, Fields | null>; sheetUpdates: number }

const fail = (...lines: string[]): never => {
  console.error(lines.join('\n'))
  process.exit(1)
}
const readJson = (path: string) => {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    return fail(`Cannot read ${path}: ${(error as Error).message}`)
  }
}
/** Never leaves half a file behind. */
function writeJson(path: string, value: unknown) {
  mkdirSync(FOLDER, { recursive: true })
  writeFileSync(`${path}.tmp`, JSON.stringify(value, null, 1))
  renameSync(`${path}.tmp`, path)
}

async function call(path: string, init?: RequestInit): Promise<any> {
  const response = await fetch(BASE + path, init).catch(() => fail(`Dianote is not running at ${BASE}. Start it with: npm run dev`))
  if (!response.ok) fail(`${path} answered ${response.status}: ${await response.text()}`)
  return response.json()
}
async function send(ops: Op[]) {
  for (let i = 0; i < ops.length; i += 50) {
    const changes = ops.slice(i, i + 50).map((op) => ({ bodyRev: 0, ...op, client: 'sync-artifact' }))
    const { results } = await call('/api/changes', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: BASE }, body: JSON.stringify({ changes }) })
    const errors = results.flatMap((result: any, n: number) => (result.error ? [`${changes[n].set.title ?? changes[n].id}: ${result.error}`] : []))
    if (errors.length) fail('Stopped, because Dianote refused some changes. Export the Sheet again and run plan: it carries on from here.', ...errors)
  }
}

const statePath = (project: string) => join(FOLDER, `${project}.json`)
const planPath = (project: string) => join(FOLDER, `${project}.plan.json`)
const editsPath = (project: string) => join(FOLDER, `${project}.sheet.json`)
const states = (): State[] =>
  !existsSync(FOLDER) ? [] : readdirSync(FOLDER).filter((name) => /^[\w-]+\.json$/.test(name)).map((name) => readJson(join(FOLDER, name)))
const sheetId = (url: string) => /\/artifact\/(?:[^/?#]*-)?([A-Za-z0-9]+)\/?(?:[?#].*)?$/.exec(url)?.[1] ?? fail(`This is not a link to a Claude artifact: ${url}`)
const clean = (text: string) => text.replace(/\r\n?/g, '\n').trim()

// ------------------------------------------------------------- reading

const mapOf = (rows: any[]) => new Map<string, any>(rows.map((row) => [row.id, row]))
const graphOf = (data: any, links = data.links) => new Graph(mapOf(data.items), links, mapOf(data.junctions))
const tasksOf = (data: any, project: string): any[] => data.items.filter((item: any) => item.type === 'task' && item.project_id === project && !item.deleted_at)

/** What comes right before a task: by an arrow of its own, and through junctions. */
function before(graph: Graph, id: string) {
  const direct = new Map<string, string>()
  const through = new Set<string>()
  const seen = new Set<string>()
  const visit = (at: string) => {
    for (const link of graph.linksInto(at)) {
      if (graph.junctions.has(link.from_id)) {
        if (!seen.has(link.from_id)) visit((seen.add(link.from_id), link.from_id))
      } else if (at === id) direct.set(link.from_id, link.id)
      else through.add(link.from_id)
    }
  }
  visit(id)
  return { direct, through }
}

function fieldsOf(item: any, graph: Graph, names: Map<string, string>, base?: Partial<Fields>, alive?: ReadonlySet<string>): Fields {
  const { direct, through } = before(graph, item.id)
  const known = [...direct.keys(), ...through].flatMap((id) => names.get(id) ?? [])
  // An arrow from a task that was just deleted is hidden, not removed. Whether it goes depends on what happens to that task.
  const hidden = alive ? ids(base?.after ?? '').filter((id) => !alive.has(id)) : []
  return {
    title: clean(item.title), status: STATUS[item.status], due: item.due_date ?? '', start: item.start_date ?? '',
    milestone: item.milestone ? 'Yes' : '', notes: clean(item.body), after: listOf([...known, ...hidden]),
  }
}

interface Row { number: number; id: string; hadId: boolean; fields: Fields; problems: Partial<Record<Field, string>> }
interface Table { name: string; header: number; last: number; column: Record<'id' | Field, number>; rows: Row[] }

function readTable(file: string): Table {
  const sheets: Record<string, string[][]> = JSON.parse(execFileSync('python3', ['-I', join(import.meta.dirname, 'cells.py'), resolve(file)], { encoding: 'utf8', maxBuffer: 1 << 28 }))
  for (const [name, cells] of Object.entries(sheets)) {
    const at = cells.findIndex((row) => Object.values(HEADERS).every((header) => row.some((cell) => cell.trim().toLowerCase() === header.toLowerCase())))
    if (at < 0) continue
    const find = (header: string) => cells[at].findIndex((cell) => cell.trim().toLowerCase() === header.toLowerCase())
    const column = Object.fromEntries(Object.entries(HEADERS).map(([key, header]) => [key, find(header)])) as Table['column']
    const table: Table = { name, header: at + 1, last: at + 1, column, rows: [] }
    cells.slice(at + 1).forEach((row, n) => {
      const cell = (key: 'id' | Field) => clean(row[column[key]] ?? '')
      if (row.some((value) => value.trim())) table.last = at + 2 + n
      if (!(Object.keys(HEADERS) as Field[]).some((key) => cell(key))) return
      const problems: Row['problems'] = {}
      const id = cell('id').toUpperCase()
      if (!cell('title')) problems.title = 'has no task name'
      const status = Object.values(STATUS).find((label) => label.toLowerCase() === cell('status').toLowerCase())
      if (cell('status') && !status) problems.status = `has the status “${cell('status')}”, which Dianote does not have`
      for (const field of ['due', 'start'] as const) if (cell(field) && !isIsoDate(cell(field))) problems[field] = `has “${cell(field)}” under ${HEADERS[field]}, which is not a date`
      if (!/^(yes|no|true|false)?$/i.test(cell('milestone'))) problems.milestone = `has “${cell('milestone')}” under Milestone, which takes Yes or blank`
      const odd = ids(cell('after')).filter((name) => !/^T[1-9]\d*$/.test(name))
      if (odd.length) problems.after = `has “${cell('after')}” under After, which takes IDs such as T1, T2`
      table.rows.push({
        number: at + 2 + n, id, hadId: !!id, problems,
        fields: {
          title: cell('title').replace(/\s*\n\s*/g, ' '), status: status ?? STATUS.todo, due: cell('due'), start: cell('start'),
          milestone: /^(yes|true)$/i.test(cell('milestone')) ? 'Yes' : '', notes: cell('notes'), after: odd.length ? cell('after') : listOf(ids(cell('after'))),
        },
      })
    })
    return table
  }
  return fail(`No sheet has the columns of the tracker template: ${Object.values(HEADERS).join(', ')}. See “Trackers without the template” in link-artifact.`)
}

// ------------------------------------------------------------ planning

async function plan(state: State, file: string, revision: number, decisions: Decisions) {
  const { project } = state
  const table = readTable(file)
  const data = await call('/api/sync?since=0')
  const home = data.items.find((item: any) => item.id === project && !item.deleted_at) ?? fail('The linked project was deleted in Dianote. Restore it, or use unlink.')
  const tasks = tasksOf(data, project)

  const strange = table.rows.filter((row) => row.id && !/^T[1-9]\d*$/.test(row.id))
  if (strange.length) fail(...strange.map((row) => `Row ${row.number} has the ID “${row.id}”. IDs look like T12. Clear it, and the sync gives the row one.`))
  const twice = table.rows.filter((row) => row.id && table.rows.some((other) => other !== row && other.id === row.id))
  if (twice.length) fail('Some rows have the same ID. Clear it in the copies, and the sync gives them new ones:', ...twice.map((row) => `  Row ${row.number}: ${row.id} ${row.fields.title}`))

  // Give every task and row an ID, and pair what has the same name on both sides but was never paired.
  const known: Record<string, string> = { ...state.ids }
  const paired: string[] = []
  let highest = Math.max(0, ...[...Object.keys(known), ...table.rows.flatMap((row) => row.id || [])].map((id) => Number(id.slice(1))))
  const next = () => `T${++highest}`
  const lone = <T,>(list: T[], name: (value: T) => string) => (title: string) => {
    const same = list.filter((value) => name(value).toLowerCase() === title.toLowerCase())
    return same.length === 1 ? same[0] : null
  }
  // An ID that was given but never reached the Sheet does not count as paired.
  const idOf = (item: any) => Object.keys(known).find((id) => known[id] === item.id)
  const free = tasks.filter((item) => {
    const id = idOf(item)
    return !id || (!state.base[id] && !table.rows.some((row) => row.id === id))
  })
  const loose = table.rows.filter((row) => row.fields.title && !known[row.id])
  const [taskNamed, rowNamed] = [lone(free, (item) => clean(item.title)), lone(loose, (row) => row.fields.title)]
  for (const row of loose) {
    const item = taskNamed(row.fields.title)
    if (!item || rowNamed(row.fields.title) !== row) continue
    const old = idOf(item)
    if (old) delete known[old]
    row.id ||= old ?? next()
    known[row.id] = item.id
    paired.push(`${row.id} ${row.fields.title}`)
  }
  for (const item of free) if (!idOf(item)) known[next()] = item.id
  // Kept from now on, so that a sync that stops halfway makes no doubles.
  writeJson(statePath(project), { ...state, ids: { ...known } })
  const problems: string[] = []
  const skip = new Set<string>()
  for (const row of table.rows) {
    const found = Object.values(row.problems)
    if (!row.id && found.length) problems.push(...found.map((text) => `Row ${row.number} ${text}. The row is not synced yet.`))
    else row.id ||= next()
  }
  const rows = new Map(table.rows.filter((row) => row.id).map((row) => [row.id, row]))

  const names = new Map(Object.entries(known).map(([id, item]) => [item, id]))
  const graph = graphOf(data)
  const alive = new Set(tasks.map((item) => names.get(item.id)!))
  const items = new Map(tasks.map((item) => [names.get(item.id)!, item]))
  const sheet = Object.fromEntries([...rows].map(([id, row]) => [id, row.fields]))
  const dianote = Object.fromEntries([...items].map(([id, item]) => [id, fieldsOf(item, graph, names, state.base[id], alive)]))

  /** Leaves out one field, or the whole task while it is new and exists on one side only. */
  const leave = (id: string, field: Field, text: string) => {
    const isNew = !state.base[id] && !(sheet[id] && dianote[id])
    const key = isNew ? id : `${id}.${field}`
    if (skip.has(key)) return false
    skip.add(key)
    problems.push(`${id} “${(sheet[id] ?? dianote[id]).title}” ${text}. ${isNew ? 'The task is' : 'That is'} not synced yet.`)
    return true
  }
  for (const [id, row] of rows) for (const [field, text] of Object.entries(row.problems)) leave(id, field as Field, text)
  for (const [id, fields] of Object.entries(dianote)) if (Buffer.byteLength(fields.notes) > MAX_NOTES) leave(id, 'notes', 'has more text than a cell can hold')

  // Leaving something out can make something else impossible, so repeat until nothing is left to refuse.
  let merged: Merged
  for (let again = true; again; ) {
    again = false
    merged = merge({ sheet, dianote, base: state.base, decisions, skip })
    const pending = new Set(merged.questions.map((question) => question.key))
    const there = (id: string) => !!merged.rows[id] || pending.has(id)
    const links = data.links.filter((link: any) => !link.deleted_at)
    const all = mapOf(data.items)
    const uuid = (id: string) => known[id] ?? id
    for (const [id, row] of Object.entries(merged.rows)) all.set(uuid(id), { ...all.get(uuid(id)), id: uuid(id), type: 'task', project_id: project, title: row.title ?? '', deleted_at: null })
    for (const id of merged.remove.dianote) all.delete(uuid(id))
    const wanted: [string, string][] = []
    for (const [id, row] of Object.entries(merged.rows)) {
      const { due = dianote[id]?.due, start = dianote[id]?.start } = row
      if (due && start && due < start) again = leave(id, 'due', 'is due before it starts') || again
      if (due && start && due < start) again = leave(id, 'start', 'starts after it is due') || again
      if (row.after === undefined) continue
      const { direct, through } = before(graph, uuid(id))
      const want = ids(row.after)
      const unknown = want.filter((name) => !there(name))
      if (unknown.length) again = leave(id, 'after', `comes after ${unknown.join(', ')}, which ${unknown.length > 1 ? 'are' : 'is'} not in the tracker or not synced`) || again
      if (want.includes(id)) again = leave(id, 'after', 'comes after itself') || again
      const kept = [...through].map((item) => names.get(item)).filter((name) => name && !want.includes(name) && merged.rows[name])
      if (kept.length) again = leave(id, 'after', `cannot lose ${kept.join(', ')} from here, because the arrow goes through a junction. Change it on the graph`) || again
      for (const [item, link] of direct) if (names.has(item) && !want.includes(names.get(item)!)) links.splice(links.findIndex((other: any) => other.id === link), 1)
      for (const name of want) if (!direct.has(uuid(name)) && !through.has(uuid(name))) wanted.push([name, id])
    }
    if (again) continue
    for (const [from, to] of wanted) {
      const link: any = { id: `${from}>${to}`, from_id: uuid(from), to_id: uuid(to), kind: 'then', deleted_at: null }
      const reason = pending.has(from) ? null : new Graph(all, links, mapOf(data.junctions)).refuse(link)
      if (reason === 'These are already linked.') continue
      if (reason) again = leave(to, 'after', `cannot come after ${from}: ${reason.replace(/\.$/, '')}`) || again
      else links.push(link)
    }
  }
  merged = merged!

  // What to change in Dianote.
  const fresh: Record<string, string> = {}
  const changes: Plan = { made: new Date().toISOString(), ids: fresh, items: [], after: {}, seen: {}, sheetUpdates: 0 }
  const told: Record<'sheet' | 'dianote', string[]> = { sheet: [], dianote: [] }
  const short = (text: string) => (text ? `“${text.replace(/\n/g, ' ⏎ ').slice(0, 70)}${text.length > 70 ? '…' : ''}”` : 'blank')
  const different = (id: string, row: Partial<Fields>, side?: Fields) => FIELDS.filter((field) => row[field] !== undefined && (!side || row[field] !== side[field]))
  const describe = (id: string, row: Partial<Fields>, side?: Fields) =>
    side ? different(id, row, side).map((field) => `${id} ${short(side.title)} ${HEADERS[field]}: ${short(side[field])} → ${short(row[field]!)}`) : [`${id} ${short(row.title!)} ${state.base[id] ? 'comes back' : 'is new'}`]
  for (const [id, row] of Object.entries(merged.rows)) {
    const item = items.get(id)
    const changed = different(id, row, dianote[id])
    if (!changed.length && item) continue
    told.dianote.push(...describe(id, row, dianote[id]))
    const uuid = (known[id] ??= fresh[id] = randomUUID())
    changes.seen[id] = dianote[id] ?? null
    const set: Record<string, unknown> = item ? {} : { type: 'task', project_id: project, deleted: false }
    for (const field of changed) {
      const value = row[field]!
      if (field === 'title') set.title = value
      else if (field === 'notes') set.body = value
      else if (field === 'status') set.status = Object.keys(STATUS).find((key) => STATUS[key] === value)
      else if (field === 'due') set.due_date = value || null
      else if (field === 'start') set.start_date = value || null
      else if (field === 'milestone') set.milestone = value === 'Yes'
      else changes.after[id] = value
    }
    if (Object.keys(set).length) changes.items.push({ of: 'item', id: uuid, set, bodyRev: item?.body_rev ?? 0 })
  }
  for (const id of merged.remove.dianote) {
    told.dianote.push(`${id} ${short(dianote[id].title)} is deleted`)
    changes.seen[id] = dianote[id]
    changes.items.push({ of: 'item', id: known[id], set: { deleted: true } })
  }

  // What to change in the Sheet: cells first, then new rows, then deleted ones, so that row numbers hold.
  const letter = (n: number): string => (n < 26 ? '' : letter(Math.floor(n / 26) - 1)) + String.fromCharCode(65 + (n % 26))
  const value = (key: 'id' | Field, text: string) => (!text ? null : key === 'due' || key === 'start' ? { date: text } : key === 'title' || key === 'notes' ? `'${text}` : text)
  /** Cells next to each other go together, and columns of the user's own are left out. */
  const write = (top: number, lines: Partial<Record<'id' | Field, string>>[]) => {
    const columns = (Object.keys(lines[0]) as ('id' | Field)[]).sort((a, b) => table.column[a] - table.column[b])
    const groups: ('id' | Field)[][] = []
    for (const key of columns) {
      const group = groups.at(-1)
      if (group && table.column[group.at(-1)!] === table.column[key] - 1) group.push(key)
      else groups.push([key])
    }
    return groups.map((group) => ({ kind: 'writeCells', sheet: table.name, topLeft: letter(table.column[group[0]]) + top, rows: lines.map((line) => group.map((key) => value(key, line[key]!))) }))
  }
  const edits: any[] = []
  const added: Record<'id' | Field, string>[] = []
  for (const [id, row] of Object.entries(merged.rows)) {
    const old = rows.get(id)
    if (!old) {
      added.push({ id, ...(row as Fields) })
      told.sheet.push(...describe(id, row))
      continue
    }
    const cells: Partial<Record<'id' | Field, string>> = Object.fromEntries(different(id, row, old.fields).map((field) => [field, row[field]]))
    told.sheet.push(...describe(id, row, old.fields))
    if (!old.hadId) cells.id = id
    if (Object.keys(cells).length) edits.push(...write(old.number, [cells]))
  }
  const numbered = [...rows.values()].filter((row) => !row.hadId && merged.rows[row.id]).length
  if (added.length) {
    const empty = table.last === table.header
    const count = added.length - (empty ? 1 : 0)
    // A row that is inserted takes over the dropdowns of the one beside it.
    if (count) edits.push({ kind: 'insertRows', sheet: table.name, besideRow: empty ? table.header + 1 : table.last, side: 'below', count })
    for (let i = 0; i < added.length; i += 100) edits.push(...write(table.last + 1 + i, added.slice(i, i + 100)))
  }
  for (const id of [...merged.remove.sheet].sort((a, b) => rows.get(b)!.number - rows.get(a)!.number)) {
    told.sheet.push(`${id} ${short(sheet[id].title)} is deleted (row ${rows.get(id)!.number})`)
    edits.push({ kind: 'deleteRows', sheet: table.name, rows: String(rows.get(id)!.number) })
  }
  const updates: any[][] = []
  let cells = 0
  for (const edit of edits) {
    const size = edit.rows instanceof Array ? edit.rows.length * edit.rows[0].length : 0
    if (!updates.length || updates.at(-1)!.length >= MAX_EDITS || cells + size > MAX_CELLS) {
      updates.push([])
      cells = 0
    }
    updates.at(-1)!.push(edit)
    cells += size
  }
  changes.sheetUpdates = updates.length

  // Report.
  const section = (title: string, lines: string[]) => lines.length && console.log(`\n${title}\n${lines.map((line) => `  ${line}`).join('\n')}`)
  console.log(`${home.title} ↔ ${state.url}`)
  section('Paired, because both sides have a task with this name:', paired)
  section('To change in Dianote:', told.dianote)
  section('To change in the Sheet:', [...told.sheet, ...(numbered ? [`${numbered} new ${numbered > 1 ? 'rows get IDs' : 'row gets an ID'}`] : [])])
  section('Left out:', problems)
  section('Ask the user:', merged.questions.map((question) => question.goneFrom
    ? `${question.key} ${short(question.title)} is gone from ${question.goneFrom === 'sheet' ? 'the Sheet' : 'the Dianote project (deleted, moved or turned into a note)'}, but still in ${question.goneFrom === 'sheet' ? 'Dianote' : 'the Sheet'}: "delete" or "restore"`
    : `${question.key} ${short(question.title)}\n      sheet:   ${question.sheet || '(blank)'}\n      dianote: ${question.dianote || '(blank)'}`))

  rmSync(planPath(project), { force: true })
  rmSync(editsPath(project), { force: true })
  const busy = changes.items.length || Object.keys(changes.after).length || updates.length
  const done = !busy && !merged.questions.length
  // Fields that agree are remembered at once. The rest is once a later plan sees that they agree.
  writeJson(statePath(project), { ...state, ids: Object.fromEntries(Object.entries(known).filter(([id]) => !fresh[id])), base: merged.base, synced: done && !problems.length ? changes.made : state.synced })
  if (done) return console.log(problems.length ? '\nThe rest is in sync.' : '\nIn sync.')
  if (merged.questions.length) return console.log('\nNothing is ready to apply yet. Put the answers in a decisions file and run plan again with it.')
  writeJson(planPath(project), changes)
  if (updates.length) {
    writeJson(editsPath(project), updates.map((list, n) => ({ kind: 'applyEdits', base: n ? 'the revision that the update before this returned' : revision, edits: list })))
    console.log(`\nSheet updates, to send first: ${editsPath(project)}`)
  }
  console.log(`\nThen: sync.ts apply ${project}${updates.length ? ' --sheet-written' : ''}`)
}

// ------------------------------------------------------------ applying

async function apply(state: State, written: boolean) {
  const { project } = state
  if (!existsSync(planPath(project))) fail('There is no plan to apply. Run plan first.')
  const todo: Plan = readJson(planPath(project))
  if (todo.sheetUpdates && !written) fail(`Send the updates in ${editsPath(project)} to the Sheet first. Then add --sheet-written.`)
  const known = { ...state.ids, ...todo.ids }
  const names = new Map(Object.entries(known).map(([id, item]) => [item, id]))
  let data = await call('/api/sync?since=0')
  let graph = graphOf(data)
  const tasks = tasksOf(data, project)
  const alive = new Set(tasks.flatMap((item) => names.get(item.id) ?? []))
  const now = new Map(tasks.map((item) => [names.get(item.id), fieldsOf(item, graph, names, state.base[names.get(item.id)!], alive)]))
  const moved = Object.entries(todo.seen).filter(([id, seen]) => FIELDS.some((field) => (now.get(id)?.[field] ?? null) !== (seen?.[field] ?? null)))
  if (moved.length) fail('These changed in Dianote since the plan was made, so nothing was changed there. Export the Sheet again and run plan:', ...moved.map(([id, seen]) => `  ${id} ${seen?.title ?? ''}`))

  // Before anything is sent, so that a second try makes no doubles.
  writeJson(statePath(project), { ...state, ids: known })
  await send(todo.items)
  data = await call('/api/sync?since=0')
  graph = graphOf(data)
  const removed: Op[] = []
  const made: Op[] = []
  for (const [id, after] of Object.entries(todo.after)) {
    const { direct, through } = before(graph, known[id])
    const want = ids(after).map((name) => known[name])
    for (const [item, link] of direct) if (names.has(item) && !want.includes(item)) removed.push({ of: 'link', id: link, set: { deleted: true } })
    for (const item of want) if (!direct.has(item) && !through.has(item)) made.push({ of: 'link', id: randomUUID(), set: { from_id: item, to_id: known[id], kind: 'then' } })
  }
  await send([...removed, ...made])
  rmSync(planPath(project))
  rmSync(editsPath(project), { force: true })
  console.log(`Dianote is updated: ${BASE}/project/${project}/graph\nNow export the Sheet again and run plan once more. It has to say “In sync”.`)
}

// ------------------------------------------------------------ commands

const [command, ...args] = process.argv.slice(2)

/** By project ID, by the project's name, or by the Sheet's link. */
async function find(wanted = fail(USAGE) as string): Promise<State> {
  const all = states()
  const data = await call('/api/sync?since=0')
  const title = (id: string) => data.items.find((item: any) => item.id === id)?.title ?? ''
  const id = wanted.includes('/artifact/') ? sheetId(wanted) : null
  const found = all.filter((state) => state.project === wanted || (id && sheetId(state.url) === id) || title(state.project).toLowerCase() === wanted.toLowerCase())
  if (found.length !== 1) fail(found.length ? `Several linked projects are called ${wanted}. Use the ID.` : `${wanted} is not linked. See: sync.ts links`)
  if (found[0].server !== BASE) fail(`This link was made with ${found[0].server}, not ${BASE}.`)
  return found[0]
}

if (command === 'projects' || command === 'links') {
  const data = await call('/api/sync?since=0')
  const all = states()
  for (const project of data.items.filter((item: any) => item.type === 'project')) {
    const state = all.find((other) => other.project === project.id)
    if (command === 'links' && !state) continue
    console.log(`${project.id}  ${project.title}, ${tasksOf(data, project.id).length} tasks${state ? `, linked to ${state.url}, last in sync ${state.synced ?? 'never'}` : ''}`)
  }
} else if (command === 'link') {
  const [url, target] = args
  if (!url || !target) fail(USAGE)
  const all = states()
  const data = await call('/api/sync?since=0')
  const other = all.find((state) => sheetId(state.url) === sheetId(url))
  if (other) fail(`This Sheet is already linked, to the project ${other.project}.`)
  const title = target.startsWith('new:') ? target.slice(4).trim() : null
  const old = data.items.find((item: any) => item.type === 'project' && (title ? item.title.toLowerCase() === title.toLowerCase() : item.id === target))
  if (title === '') fail(USAGE)
  if (title && old) fail(`There already is a project called ${old.title}. Use its ID: ${old.id}`)
  if (!title && !old) fail(`There is no project with the ID ${target}.`)
  if (old && existsSync(statePath(old.id))) fail(`${old.title} is already linked to a Sheet.`)
  const project = old?.id ?? randomUUID()
  const line = `Tracker: <${url}>`
  // The link shows on the project's page too.
  const body = old?.body.includes(url) ? old.body : [old?.body.trimEnd(), line].filter(Boolean).join('\n\n')
  await send([{ of: 'item', id: project, set: { ...(title && { type: 'project', title }), body }, bodyRev: old?.body_rev ?? 0 }])
  writeJson(statePath(project), { url, project, server: BASE, ids: {}, base: {}, synced: null } satisfies State)
  console.log(`Linked ${title ?? old.title} (${project}). Nothing is synced yet: run plan.`)
} else if (command === 'unlink') {
  const state = await find(args[0])
  mkdirSync(join(FOLDER, 'unlinked'), { recursive: true })
  renameSync(statePath(state.project), join(FOLDER, 'unlinked', `${state.project}-${Date.now()}.json`))
  for (const path of [planPath(state.project), editsPath(state.project)]) rmSync(path, { force: true })
  console.log('Unlinked. The Sheet and the project both keep what they have.')
} else if (command === 'plan') {
  const [project, file, revision, decisions] = args
  if (!file || !/^\d+$/.test(revision ?? '')) fail(USAGE)
  await plan(await find(project), file, Number(revision), decisions ? readJson(decisions) : {})
} else if (command === 'apply') await apply(await find(args[0]), args.includes('--sheet-written'))
else fail(USAGE)

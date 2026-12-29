/**
 * Checks a plan.json, adds it to the running app, reads it back, or takes it out again.
 * See SKILL.md for the format. Uses the app's own rules for links and layout.
 */
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { Graph } from '../../../../shared/graph.ts'
import { tidy } from '../../../../src/graph/layout.ts'

const BASE = process.env.DIANOTE_URL ?? 'http://localhost:5180'
const BOX = { width: 210, height: 66 }
const JUNCTION = { width: 22, height: 22 }
const STATUSES = ['todo', 'doing', 'done', 'skipped', 'cancelled']
const USAGE = 'Usage: import.ts projects | show <project id> | check <plan.json> | run <plan.json> | undo <plan.json>'

interface PlanItem { key: string; title: string; type?: string; status?: string; start?: string; due?: string; milestone?: boolean; body?: string; x?: number; y?: number }
interface Plan {
  source?: string
  project: { id?: string; new?: string }
  items: PlanItem[]
  junctions?: { key: string; x?: number; y?: number }[]
  links?: { from: string; to: string; kind?: 'then' | 'related' }[]
}
interface Op { of: 'item' | 'junction' | 'link'; id: string; set: Record<string, any> }
/** Kept beside the plan: which IDs it was given, so that a second run makes no doubles, and undo knows what to remove. */
interface Record_ { base: string; done: boolean; ops: Op[]; updated: Record<string, string> }

const fail = (...lines: string[]): never => {
  console.error(lines.join('\n'))
  process.exit(1)
}

async function call(path: string, init?: RequestInit): Promise<any> {
  const response = await fetch(BASE + path, init).catch(() => fail(`Dianote is not running at ${BASE}. Start it with: npm run dev`))
  if (!response.ok) fail(`${path} answered ${response.status}: ${await response.text()}`)
  return response.json()
}
const sync = () => call('/api/sync?since=0')

async function send(ops: Op[]) {
  for (let i = 0; i < ops.length; i += 50) {
    const changes = ops.slice(i, i + 50).map((op) => ({ ...op, bodyRev: 0, client: 'import-tasks' }))
    const { results } = await call('/api/changes', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: BASE }, body: JSON.stringify({ changes }) })
    const errors = results.flatMap((result: any, n: number) => (result.error ? [`${changes[n].of} ${changes[n].set.title ?? result.id}: ${result.error}`] : []))
    if (errors.length) fail('Stopped. Some changes were refused:', ...errors)
  }
}

const words = (title: string) => new Set(title.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
function alike(a: string, b: string) {
  const [x, y] = [words(a), words(b)]
  const shared = [...x].filter((word) => y.has(word)).length
  return shared > 0 && shared / Math.min(x.size, y.size) >= 0.75
}
const isDate = (value: unknown) =>
  typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().startsWith(value)

/** Turns the plan into changes, or stops with everything that is wrong with it. */
function prepare(plan: Plan, data: any): Op[] {
  const errors: string[] = []
  const { items = [], junctions = [], links = [], project } = plan
  if (!project || !!project.id === !!project.new) fail('The plan needs a project: { "id": … } or { "new": "Name" }. Ask the user which one.')
  if (project.id && !data.items.some((item: any) => item.id === project.id && item.type === 'project')) fail(`There is no project with the ID ${project.id}.`)
  if (project.new && data.items.some((item: any) => item.type === 'project' && item.title.toLowerCase() === project.new!.toLowerCase())) fail(`There already is a project called ${project.new}. Use its ID.`)
  if (!items.length) fail('The plan has no items.')

  const ids = new Map<string, string>()
  for (const { key } of [...items, ...junctions]) {
    if (!key) errors.push('An item or junction has no key.')
    else if (ids.has(key)) errors.push(`The key ${key} is used twice.`)
    ids.set(key, randomUUID())
  }
  const known = new Set(['key', 'title', 'type', 'status', 'start', 'due', 'milestone', 'body', 'x', 'y'])
  for (const item of items) {
    const name = item.title || item.key
    for (const field of Object.keys(item)) if (!known.has(field)) errors.push(`${name}: unknown field ${field}. Put it in the body.`)
    if (!item.title?.trim()) errors.push(`${name}: no title.`)
    if (item.title?.length > 1000) errors.push(`${name}: the title is too long.`)
    if (item.type && item.type !== 'task' && item.type !== 'note') errors.push(`${name}: type must be task or note.`)
    if (item.status && !STATUSES.includes(item.status)) errors.push(`${name}: status must be one of ${STATUSES.join(', ')}.`)
    if (item.type === 'note' && (item.status || item.milestone)) errors.push(`${name}: a note has no status and is not a milestone.`)
    for (const field of ['start', 'due'] as const) if (item[field] != null && !isDate(item[field])) errors.push(`${name}: ${field} must be a real date, as YYYY-MM-DD.`)
    if (item.start && item.due && item.due < item.start) errors.push(`${name}: due before it starts.`)
  }
  const nodes = [...items, ...junctions]
  const placed = nodes.filter((node) => Number.isFinite(node.x) && Number.isFinite(node.y)).length
  if (placed && placed < nodes.length) errors.push(`Only ${placed} of ${nodes.length} have x and y. Give them to all, or to none.`)

  const existing = new Set(data.items.map((item: any) => item.id))
  const end = (name: string) => ids.get(name) ?? (existing.has(name) ? name : (errors.push(`A link names ${name}, which is not in the plan or the app.`), ''))
  const linkOps: Op[] = links.map(({ from, to, kind = 'then' }) => ({ of: 'link', id: randomUUID(), set: { from_id: end(from), to_id: end(to), kind } }))
  if (errors.length) fail('The plan has mistakes:', ...errors)

  const projectId = project.id ?? randomUUID()
  const at = positions(plan, ids, linkOps, project.id ? data : { items: [], junctions: [] }, projectId, placed > 0)
  const ops: Op[] = []
  if (project.new) ops.push({ of: 'item', id: projectId, set: { type: 'project', title: project.new } })
  for (const item of items) {
    const id = ids.get(item.key)!
    const type = item.type ?? 'task'
    ops.push({ of: 'item', id, set: {
      type, title: item.title.trim(), body: item.body ?? '', project_id: projectId, start_date: item.start ?? null, due_date: item.due ?? null, ...at.get(id),
      ...(type === 'task' && { status: item.status ?? 'todo', milestone: !!item.milestone }),
    } })
  }
  for (const { key } of junctions) ops.push({ of: 'junction', id: ids.get(key)!, set: { project_id: projectId, ...at.get(ids.get(key)!) } })

  // Try the links in the order they will be saved.
  const allItems = new Map<string, any>(data.items.map((item: any) => [item.id, item]))
  const allJunctions = new Map<string, any>(data.junctions.map((junction: any) => [junction.id, junction]))
  for (const { of, id, set } of ops) (of === 'item' ? allItems : allJunctions).set(id, { id, project_id: null, deleted_at: null, ...set })
  const saved = [...data.links]
  linkOps.forEach((op, n) => {
    const link: any = { id: op.id, deleted_at: null, ...op.set }
    const reason = new Graph(allItems, saved, allJunctions).refuse(link)
    if (reason) errors.push(`Link ${links[n].from} → ${links[n].to}: ${reason}`)
    else saved.push(link)
  })
  if (errors.length) fail('Some links are not possible:', ...errors)
  return [...ops, ...linkOps]
}

/** Top left corners, below what the project already has. */
function positions(plan: Plan, ids: Map<string, string>, links: Op[], data: any, projectId: string, fromSource: boolean) {
  const nodes = [
    ...plan.items.map((node) => ({ ...node, id: ids.get(node.key)!, ...BOX })),
    ...(plan.junctions ?? []).map((node) => ({ ...node, id: ids.get(node.key)!, ...JUNCTION })),
  ]
  const at = new Map<string, { x: number; y: number }>()
  // The source's own arrangement, enlarged just enough that no boxes touch.
  let scale = 0
  if (fromSource) {
    nodes.forEach((a, i) => nodes.slice(i + 1).forEach((b) => {
      const across = ((a.width + b.width) / 2 + 20) / Math.abs(a.x! - b.x!)
      const down = ((a.height + b.height) / 2 + 30) / Math.abs(a.y! - b.y!)
      scale = Math.max(scale, Math.min(across, down))
    }))
    scale ||= 1
  }
  const width = fromSource ? (Math.max(...nodes.map((n) => n.x!)) - Math.min(...nodes.map((n) => n.x!))) * scale : 0
  if (fromSource && width <= Math.max(4000, nodes.length * 250)) {
    for (const node of nodes) at.set(node.id, { x: node.x! * scale - node.width / 2, y: node.y! * scale - node.height / 2 })
  } else {
    if (fromSource) console.log('Two boxes are almost on top of each other in the source, so the graph is laid out by its links instead.')
    const arrows = links.map(({ set }) => ({ from: set.from_id, to: set.to_id, kind: set.kind }))
    for (const [id, spot] of tidy(nodes.map((node) => ({ id: node.id, width: node.width, height: node.height, x: null, y: null })), arrows)) at.set(id, spot)
  }
  const taken = [...data.items, ...data.junctions].filter((node: any) => node.project_id === projectId && node.x !== null && node.y !== null)
  const left = taken.length ? Math.min(...taken.map((node: any) => node.x)) : 0
  const top = taken.length ? Math.max(...taken.map((node: any) => node.y)) + BOX.height + 120 : 0
  const spots = [...at.values()]
  const [x0, y0] = [Math.min(...spots.map((s) => s.x)), Math.min(...spots.map((s) => s.y))]
  for (const [id, spot] of at) at.set(id, { x: Math.round(spot.x - x0 + left), y: Math.round(spot.y - y0 + top) })
  return at
}

function summary(plan: Plan, ops: Op[], data: any) {
  const count = (test: (op: Op) => boolean) => ops.filter(test).length
  const target = plan.project.new ? `new project ${plan.project.new}` : data.items.find((item: any) => item.id === plan.project.id).title
  console.log(`Into: ${target}`)
  console.log(`Tasks ${count((op) => op.set.type === 'task' && !op.set.milestone)}, milestones ${count((op) => !!op.set.milestone)}, notes ${count((op) => op.set.type === 'note')}, junctions ${count((op) => op.of === 'junction')}, links ${count((op) => op.of === 'link')}`)
  const there = data.items.filter((item: any) => plan.project.id && item.project_id === plan.project.id && !ops.some((op) => op.id === item.id))
  for (const op of ops) {
    if (op.of !== 'item' || op.set.type === 'project') continue
    for (const item of there) if (alike(op.set.title, item.title)) console.log(`Possible duplicate: "${op.set.title}" and existing "${item.title}" (${item.id})`)
  }
}

const [command, target] = process.argv.slice(2)
const recordPath = `${target}.imported.json`
const record: Record_ | null = target && existsSync(recordPath) ? JSON.parse(readFileSync(recordPath, 'utf8')) : null
const save = (next: Record_) => writeFileSync(recordPath, JSON.stringify(next, null, 1))
if (!['projects', 'show', 'check', 'run', 'undo'].includes(command) || (command !== 'projects' && !target)) fail(USAGE)
if (record && record.base !== BASE) fail(`This plan was imported at ${record.base}, not ${BASE}.`)
const data = await sync()

if (command === 'projects') {
  for (const project of data.items.filter((item: any) => item.type === 'project')) {
    console.log(`${project.id}  ${project.title}${project.archived ? ' (archived)' : ''}, ${data.items.filter((item: any) => item.project_id === project.id).length} items`)
  }
} else if (command === 'show') {
  for (const item of data.items.filter((item: any) => item.project_id === target)) {
    console.log(`${item.id}  ${item.type}${item.milestone ? ' milestone' : ''}  ${item.status ?? '-'}  ${item.title}`)
  }
} else if (command === 'undo') {
  if (!record) fail('This plan has not been imported.')
  const now = new Map<string, any>([...data.items, ...data.links, ...data.junctions].map((row: any) => [row.id, row]))
  const mine = record!.ops.filter((op) => now.has(op.id))
  const added = new Set(record!.ops.map((op) => op.id))
  const project = mine.find((op) => op.set.type === 'project')
  const kept = new Set(mine.filter((op) => op.of === 'item' && op !== project && record!.updated[op.id] && now.get(op.id).updated_at !== record!.updated[op.id]).map((op) => op.id))
  if (project && (kept.size || data.items.some((item: any) => item.project_id === project.id && !added.has(item.id)))) kept.add(project.id)
  const removed = mine.filter((op) => !kept.has(op.id) && !(op.of === 'link' && kept.has(op.set.from_id) && kept.has(op.set.to_id)))
  const order = ['link', 'junction', 'item']
  await send(removed.sort((a, b) => order.indexOf(a.of) - order.indexOf(b.of)).map(({ of, id }) => ({ of, id, set: { deleted: true } })))
  for (const id of kept) console.log(`Kept, because it changed since or still holds something: ${now.get(id).title}`)
  console.log(`Removed ${removed.length} of ${record!.ops.length}.`)
  // The record stays while something is left, so that undo can be tried again.
  if (!kept.size) renameSync(recordPath, `${target}.undone.json`)
} else {
  const plan: Plan = JSON.parse(readFileSync(target, 'utf8'))
  if (record?.done) fail('This plan was already imported. Undo it first, or write a new plan with only what is new.')
  // After a run that stopped halfway, carry on with the same IDs.
  const ops = record?.ops ?? prepare(plan, data)
  summary(plan, ops, data)
  if (command === 'check') console.log('Nothing was saved.')
  else {
    const there = new Set([...data.items, ...data.links, ...data.junctions].map((row: any) => row.id))
    save({ base: BASE, done: false, ops, updated: {} })
    await send(ops.filter((op) => !there.has(op.id)))
    const after = await sync()
    const rows = new Map<string, any>([...after.items, ...after.links, ...after.junctions].map((row: any) => [row.id, row]))
    const wrong = ops.filter((op) => {
      const row = rows.get(op.id)
      // Related links are stored one way round, whichever way they were given.
      if (op.set.kind === 'related') return !row || ![row.from_id, row.to_id].includes(op.set.from_id) || ![row.from_id, row.to_id].includes(op.set.to_id)
      return !row || Object.entries(op.set).some(([key, value]) => row[key] !== value)
    })
    save({ base: BASE, done: !wrong.length, ops, updated: Object.fromEntries(ops.filter((op) => op.of === 'item' && rows.has(op.id)).map((op) => [op.id, rows.get(op.id).updated_at])) })
    if (wrong.length) fail('These are missing or differ from the plan:', ...wrong.map((op) => `${op.of} ${op.set.title ?? op.id}`))
    const id = plan.project.id ?? ops[0].id
    console.log(`Saved and checked ${ops.length}. Graph: ${BASE}/project/${id}/graph`)
  }
}

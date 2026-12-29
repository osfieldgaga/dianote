/** Exports projects from the running app as a Gantt chart. See SKILL.md. */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import type { Item } from '../../../../shared/items.ts'

// The app's own files leave out ".ts" when they import each other.
registerHooks({
  resolve(name, context, next) {
    try {
      return next(name, context)
    } catch (error) {
      if (name.startsWith('.')) return next(`${name}.ts`, context)
      throw error
    }
  },
})
const { Graph } = await import('../../../../shared/graph.ts')
const { Schedule, dateOf } = await import('../../../../src/timeline/schedule.ts')
const { today } = await import('../../../../shared/dates.ts')

const BASE = process.env.DIANOTE_URL ?? 'http://localhost:5180'
const fail = (message: string): never => {
  console.error(message)
  process.exit(1)
}
const { values: options, positionals: [target] } = parseArgs({
  allowPositionals: true,
  options: { pdf: { type: 'boolean' }, out: { type: 'string' }, scale: { type: 'string' } },
})
if (!target) fail('Usage: export.ts projects | <project id | all> [--pdf] [--out FILE.xlsx] [--scale days|weeks|months]')
if (options.scale && !['days', 'weeks', 'months'].includes(options.scale)) fail('The scale is days, weeks or months.')
if (options.out && !options.out.endsWith('.xlsx')) fail('--out must end in .xlsx. Add --pdf to get a PDF beside it.')

const response = await fetch(`${BASE}/api/sync?since=0`).catch(() => fail(`Dianote is not running at ${BASE}. Start it with: npm run dev`))
if (!response.ok) fail(`Dianote answered ${response.status}.`)
const data = await response.json()
const items = new Map<string, Item>(data.items.map((item: Item) => [item.id, item]))
const projects = [...items.values()].filter((item) => item.type === 'project')
if (target === 'projects') {
  for (const project of projects) console.log(`${project.id}  ${project.title}${project.archived ? ' (archived)' : ''}`)
  process.exit()
}
const project = items.get(target)
if (target !== 'all' && project?.type !== 'project') fail(`There is no project with the ID ${target}.`)
const chosen = target === 'all' ? projects.filter((p) => !p.archived) : [project!]

const schedule = new Schedule(items, new Graph(items, data.links, new Map(data.junctions.map((j: any) => [j.id, j]))))
const field = (item: Item, name: string) => new RegExp(`^\\s*(?:[-*]\\s+)?${name}:\\s*(.+?)\\s*$`, 'im').exec(item.body)?.[1] ?? ''
const natural = new Intl.Collator('en', { numeric: true }).compare
let left = 0

function row(item: Item) {
  const span = schedule.span(item.id)
  if (!span) return null
  // A Gantt chart shows the plan, so dates that were set win over when a task was ticked off.
  const end = item.due_date ?? dateOf(span.end)
  let start = item.milestone ? end : (item.start_date ?? dateOf(span.start))
  if (start > end) start = end
  const typed = /^(\d{1,3}(?:\.\d+)?)\s*%/.exec(field(item, 'Progress'))
  const progress = item.status === 'done' ? 1 : typed ? Math.min(+typed[1] / 100, 1) : item.status === 'todo' ? 0 : null
  const estimated = item.status !== 'done' && !item.due_date || !item.milestone && !item.start_date
  return { title: item.title || 'Untitled', owner: field(item, 'Owner'), start, end, progress, milestone: item.milestone, estimated }
}

const groups = new Map<string, NonNullable<ReturnType<typeof row>>[]>()
for (const home of chosen) {
  for (const item of items.values()) {
    if (item.project_id !== home.id) continue
    const made = item.type === 'task' && !item.archived ? row(item) : null
    if (!made) {
      left++
      continue
    }
    const name = target === 'all' ? home.title || 'Untitled' : field(item, 'Phase')
    groups.set(name, [...(groups.get(name) ?? []), made])
  }
}
if (!groups.size) fail('There are no tasks to show.')
const sections = [...groups].map(([name, rows]) => ({
  name: name || (groups.size > 1 ? 'Other' : ''),
  rows: rows.sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end) || natural(a.title, b.title)),
}))
// Numbered phases go by number, others by when they start.
const numbered = sections.every(({ name }) => /^\d/.test(name) || name === 'Other' || !sections.some((s) => /^\d/.test(s.name)))
  && sections.some(({ name }) => /^\d/.test(name))
sections.sort((a, b) => +(a.name === 'Other') - +(b.name === 'Other') || (numbered ? natural(a.name, b.name) : a.rows[0].start.localeCompare(b.rows[0].start)))

const title = target === 'all' ? 'All projects' : project!.title || 'Untitled'
const wanted = resolve(options.out ?? join(homedir(), 'Downloads', `${title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')} Gantt.xlsx`))
let out = wanted
const pdfOf = (file: string) => file.replace(/\.xlsx$/, '.pdf')
for (let n = 2; existsSync(out) || (options.pdf && existsSync(pdfOf(out))); n++) out = wanted.replace(/\.xlsx$/, ` ${n}.xlsx`)
mkdirSync(dirname(out), { recursive: true })

const made = spawnSync('python3', ['-I', join(import.meta.dirname, 'workbook.py'), out], { input: JSON.stringify({ title, today: today(), scale: options.scale, sections }), encoding: 'utf8' })
if (made.status !== 0) fail(made.stderr || String(made.error))
console.log(`Excel: ${out}`)
if (options.pdf) {
  const converted = spawnSync('soffice', ['--headless', '--convert-to', 'pdf', '--outdir', dirname(out), out], { encoding: 'utf8' })
  if (!existsSync(pdfOf(out))) fail(`The PDF could not be made. ${converted.stderr || converted.error || ''}`)
  console.log(`PDF: ${pdfOf(out)}`)
}
const rows = sections.flatMap((section) => section.rows)
console.log(`${rows.length} rows, ${rows.filter((r) => r.milestone).length} of them milestones. ${rows.filter((r) => r.estimated).length} have estimated dates. Left out: ${left} (notes, and skipped, cancelled or archived tasks).`)

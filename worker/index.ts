import type { D1Database, R2Bucket } from '@cloudflare/workers-types'
import { Hono } from 'hono'
import { Graph, type GraphItem } from '../shared/graph'
import {
  applyJunctionPatch, applyLinkPatch, applyPatch, ChangeError, MAX_FILE_BYTES,
  type Attachment, type Change, type ChangeResult, type Conflict, type Item, type Junction, type Link, type Op, type SyncResponse,
} from '../shared/items'
import { type AuthEnv, isSameOrigin, isSignedIn } from './auth'

export interface Env extends AuthEnv {
  DB: D1Database
  FILES: R2Bucket
}

type ItemRow = Omit<Item, 'archived' | 'milestone'> & { archived: number; milestone: number; body_client: string }

const COLUMNS = [
  'id', 'type', 'title', 'body', 'status', 'start_date', 'due_date', 'project_id', 'x', 'y', 'archived', 'milestone',
  'created_at', 'updated_at', 'completed_at', 'deleted_at', 'rev', 'body_rev',
] as const
const SELECT = `SELECT ${COLUMNS.join(', ')}, body_client FROM items`

const toItem = ({ body_client: _, ...row }: ItemRow): Item => ({ ...row, archived: !!row.archived, milestone: !!row.milestone })

const LINK = 'id, from_id, to_id, kind, created_at, deleted_at, seq'
const JUNCTION = 'id, project_id, x, y, created_at, deleted_at, seq'

const app = new Hono<{ Bindings: Env }>()

app.use('*', async (c, next) => {
  if (!(await isSignedIn(c.req.raw, c.env))) return c.json({ error: 'Not signed in' }, 403)
  if (!isSameOrigin(c.req.raw)) return c.json({ error: 'Wrong origin' }, 403)
  await next()
  c.header('X-Content-Type-Options', 'nosniff')
  if (!c.res.headers.has('Cache-Control')) c.header('Cache-Control', 'no-store')
})

app.get('/api/sync', async (c) => {
  const since = Number(c.req.query('since') ?? 0)
  if (!Number.isInteger(since) || since < 0) return c.json({ error: 'Invalid position' }, 400)
  const [meta, items, links, junctions, conflicts] = await c.env.DB.batch<any>([
    c.env.DB.prepare(`SELECT value FROM meta WHERE key = 'seq'`),
    // A device starting from nothing has no use for deleted items.
    c.env.DB.prepare(`${SELECT} WHERE seq > ?1 AND (?1 > 0 OR deleted_at IS NULL)`).bind(since),
    c.env.DB.prepare(`SELECT ${LINK} FROM links WHERE seq > ?1 AND (?1 > 0 OR deleted_at IS NULL)`).bind(since),
    c.env.DB.prepare(`SELECT ${JUNCTION} FROM junctions WHERE seq > ?1 AND (?1 > 0 OR deleted_at IS NULL)`).bind(since),
    c.env.DB.prepare('SELECT id, item_id, body, created_at FROM conflicts ORDER BY created_at'),
  ])
  const response: SyncResponse = {
    seq: meta.results[0].value,
    items: (items.results as ItemRow[]).map(toItem),
    links: links.results as Link[],
    junctions: junctions.results as Junction[],
    conflicts: conflicts.results as Conflict[],
  }
  return c.json(response)
})

app.post('/api/changes', async (c) => {
  const input = await c.req.json<{ changes?: Change[] }>().catch(() => null)
  const changes = input?.changes
  if (!Array.isArray(changes) || changes.length > 100) return c.json({ error: 'Invalid changes' }, 400)
  const results: ChangeResult[] = []
  for (const change of changes) {
    try {
      results.push(await saveChange(c.env.DB, change))
    } catch (error) {
      if (!(error instanceof ChangeError)) throw error
      results.push({ id: change.id, error: error.message })
    }
  }
  return c.json({ results })
})

const VALID_ID = /^[\w-]{8,64}$/

const BUMP = `UPDATE meta SET value = value + 1 WHERE key = 'seq'`
const SEQ = `(SELECT value FROM meta WHERE key = 'seq')`

async function saveLink(db: D1Database, { id, set }: Extract<Op, { of: 'link' }>): Promise<ChangeResult> {
  const existing = await db.prepare(`SELECT ${LINK} FROM links WHERE id = ?`).bind(id).first<Link>()
  const next = applyLinkPatch(existing, id, set, new Date().toISOString())
  const { results: ends } = await db
    .prepare('SELECT id, deleted_at FROM items WHERE id IN (?1, ?2) UNION ALL SELECT id, deleted_at FROM junctions WHERE id IN (?1, ?2)')
    .bind(next.from_id, next.to_id)
    .all<{ deleted_at: string | null }>()
  if (ends.length < 2) throw new ChangeError('One end of this link no longer exists.')
  // Something made and deleted within a moment arrives as deleted. Its links
  // are kept, though they count for nothing, so that undo can bring them back.
  const dormant = ends.some((end) => end.deleted_at)
  if (!next.deleted_at && !dormant) {
    const [items, links, junctions] = await db.batch<any>([
      db.prepare('SELECT id, type, title, status, project_id, deleted_at FROM items WHERE deleted_at IS NULL'),
      db.prepare(`SELECT ${LINK} FROM links WHERE deleted_at IS NULL`),
      db.prepare(`SELECT ${JUNCTION} FROM junctions WHERE deleted_at IS NULL`),
    ])
    const byId = <T extends { id: string }>(rows: T[]) => new Map(rows.map((row) => [row.id, row]))
    const graph = new Graph(byId(items.results as GraphItem[]), links.results as Link[], byId(junctions.results as Junction[]))
    const reason = graph.refuse(next)
    if (reason) throw new ChangeError(reason)
  }
  const [, , saved] = await db.batch<any>([
    db.prepare(BUMP),
    db
      .prepare(
        `INSERT INTO links (${LINK}) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ${SEQ})
         ON CONFLICT (id) DO UPDATE SET from_id = ?2, to_id = ?3, kind = ?4, deleted_at = ?6, seq = ${SEQ}`,
      )
      .bind(id, next.from_id, next.to_id, next.kind, next.created_at, next.deleted_at),
    db.prepare(`SELECT ${LINK} FROM links WHERE id = ?`).bind(id),
  ]).catch((error) => {
    if (/UNIQUE/i.test(String(error))) throw new ChangeError('These are already linked.')
    throw error
  })
  return { id, link: saved.results[0] as Link }
}

async function saveJunction(db: D1Database, { id, set }: Extract<Op, { of: 'junction' }>): Promise<ChangeResult> {
  const existing = await db.prepare(`SELECT ${JUNCTION} FROM junctions WHERE id = ?`).bind(id).first<Junction>()
  if (!existing && set.deleted === undefined && set.project_id === undefined) throw new ChangeError('This junction no longer exists.')
  const next = applyJunctionPatch(existing, id, set, new Date().toISOString())
  if (!existing && next.project_id) {
    const project = await db.prepare(`SELECT 1 FROM items WHERE id = ? AND type = 'project'`).bind(next.project_id).first()
    if (!project) throw new ChangeError('That project no longer exists.')
  }
  const [, , saved] = await db.batch<any>([
    db.prepare(BUMP),
    db
      .prepare(
        `INSERT INTO junctions (${JUNCTION}) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ${SEQ})
         ON CONFLICT (id) DO UPDATE SET x = ?3, y = ?4, deleted_at = ?6, seq = ${SEQ}`,
      )
      .bind(id, next.project_id, next.x, next.y, next.created_at, next.deleted_at),
    db.prepare(`SELECT ${JUNCTION} FROM junctions WHERE id = ?`).bind(id),
  ])
  return { id, junction: saved.results[0] as Junction }
}

async function saveChange(db: D1Database, change: Change): Promise<ChangeResult> {
  const { id, bodyRev, client } = change ?? {}
  if (typeof id !== 'string' || !VALID_ID.test(id) || !change.set || typeof change.set !== 'object' || typeof client !== 'string') {
    throw new ChangeError('Invalid change.')
  }
  if (change.of === 'link') return saveLink(db, change)
  if (change.of === 'junction') return saveJunction(db, change)
  const { set } = change

  // The write only goes through if nobody else changed the item since it was
  // read, so on a clash, read again and retry.
  for (let attempt = 0; attempt < 5; attempt++) {
    const row = await db.prepare(`${SELECT} WHERE id = ?`).bind(id).first<ItemRow>()
    const existing = row && toItem(row)
    const now = new Date().toISOString()
    const next = applyPatch(existing, id, set, now)

    if (next.project_id && next.project_id !== existing?.project_id && !next.deleted_at) {
      const project = await db
        .prepare(`SELECT 1 FROM items WHERE id = ? AND type = 'project' AND deleted_at IS NULL`)
        .bind(next.project_id)
        .first()
      if (!project) throw new ChangeError('That project no longer exists.')
    }

    const rev = (existing?.rev ?? 0) + 1
    const bodyChanged = !existing || next.body !== existing.body
    // The incoming text wins, so typing is never interrupted, and the text it
    // replaces is kept beside it. A resend from the same tab is no conflict.
    const conflict = !!row && bodyChanged && set.body !== undefined && row.body_rev !== bodyRev && row.body_client !== client && row.body !== ''
    next.rev = rev
    if (bodyChanged) next.body_rev = rev

    const values = [...COLUMNS.map((column) => (column === 'archived' || column === 'milestone' ? +next[column] : next[column])), bodyChanged ? client : row!.body_client]
    const names = [...COLUMNS, 'body_client']
    const write = existing
      ? db
          .prepare(`UPDATE items SET ${names.map((name, i) => `${name} = ?${i + 1}`).join(', ')}, seq = ${SEQ} WHERE id = ?1 AND rev = ?${names.length + 1}`)
          .bind(...values, existing.rev)
      : db
          .prepare(`INSERT OR IGNORE INTO items (${names.join(', ')}, seq) VALUES (${names.map((_, i) => `?${i + 1}`).join(', ')}, ${SEQ})`)
          .bind(...values)
    const statements = [db.prepare(BUMP)]
    if (conflict) {
      statements.push(
        db
          .prepare('INSERT INTO conflicts (id, item_id, body, created_at) SELECT ?, id, body, ? FROM items WHERE id = ? AND rev = ?')
          .bind(crypto.randomUUID(), now, id, row.rev),
      )
    }
    const outcome = await db.batch([...statements, write])
    if (outcome[outcome.length - 1].meta.changes > 0) return { id, item: next, conflict }
  }
  throw new Error('Could not save: the item kept changing')
}

app.delete('/api/conflicts/:id', async (c) => {
  await c.env.DB.prepare('DELETE FROM conflicts WHERE id = ?').bind(c.req.param('id')).run()
  return c.json({ ok: true })
})

app.get('/api/attachments', async (c) => {
  const { results } = await c.env.DB
    .prepare('SELECT id, item_id, file_name, file_type, size, created_at FROM attachments ORDER BY created_at')
    .all<Attachment>()
  return c.json({ attachments: results })
})

app.post('/api/attachments', async (c) => {
  const itemId = c.req.query('item') ?? ''
  const name = (c.req.query('name') ?? '').replace(/[\\/\u0000-\u001f\u007f]/g, '_').slice(0, 200) || 'file'
  if (Number(c.req.header('Content-Length') ?? 0) > MAX_FILE_BYTES) return c.json({ error: 'Files can be up to 25 MB.' }, 413)
  const item = await c.env.DB.prepare('SELECT 1 FROM items WHERE id = ?').bind(itemId).first()
  if (!item) return c.json({ error: 'This item no longer exists.' }, 404)

  const data = await c.req.arrayBuffer()
  if (data.byteLength > MAX_FILE_BYTES) return c.json({ error: 'Files can be up to 25 MB.' }, 413)
  const id = crypto.randomUUID()
  const type = (c.req.header('Content-Type') ?? '').split(';')[0].trim().toLowerCase() || 'application/octet-stream'
  const attachment: Attachment = { id, item_id: itemId, file_name: name, file_type: type, size: data.byteLength, created_at: new Date().toISOString() }
  await c.env.FILES.put(id, data)
  await c.env.DB
    .prepare('INSERT INTO attachments (id, item_id, file_name, file_type, size, storage_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(id, itemId, name, type, data.byteLength, id, attachment.created_at)
    .run()
  return c.json({ attachment })
})

/** Only plain picture formats open in the page. SVG can hold scripts, so it downloads. */
const INLINE = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif']

app.get('/api/files/:id', async (c) => {
  const row = await c.env.DB
    .prepare('SELECT file_name, file_type, storage_key FROM attachments WHERE id = ?')
    .bind(c.req.param('id'))
    .first<{ file_name: string; file_type: string; storage_key: string }>()
  const object = row && (await c.env.FILES.get(row.storage_key))
  if (!row || !object) return c.json({ error: 'File not found' }, 404)
  const inline = INLINE.includes(row.file_type)
  return new Response(object.body as unknown as ReadableStream, {
    headers: {
      'Content-Type': inline ? row.file_type : 'application/octet-stream',
      'Content-Length': String(object.size),
      'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(row.file_name).replace(/['()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16)}`)}`,
      'Content-Security-Policy': "default-src 'none'; sandbox",
      // A file never changes, but it stays private to this browser.
      'Cache-Control': 'private, max-age=31536000, immutable',
    },
  })
})

app.notFound((c) => c.json({ error: 'Not found' }, 404))
app.onError((error, c) => {
  console.error(error)
  return c.json({ error: 'Something went wrong on the server.' }, 500)
})

export default app

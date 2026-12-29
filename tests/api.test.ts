// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { Miniflare } from 'miniflare'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { ItemPatch, Op } from '../shared/items'
import app, { type Env } from '../worker/index'

let env: Env
let dispose: () => Promise<void>

beforeAll(async () => {
  // A throwaway database and file store, kept in memory.
  const local = new Miniflare({
    workers: [{
      config: {
        name: 'test',
        compatibilityDate: '2026-12-01',
        manifest: { mainModule: 'index.js', modules: { 'index.js': { type: 'esm', contents: 'export default { fetch: () => new Response() }' } } },
        env: { DB: { type: 'd1', id: 'test' }, FILES: { type: 'r2', name: 'test' } },
      },
    }],
  } as any)
  env = { DB: await local.getD1Database('DB'), FILES: await local.getR2Bucket('FILES') } as unknown as Env
  dispose = () => local.dispose()
  for (const file of readdirSync('migrations').sort()) {
    const sql = readFileSync(`migrations/${file}`, 'utf8').replace(/--.*$/gm, '')
    for (const statement of sql.split(';')) if (statement.trim()) await env.DB.prepare(statement).run()
  }
}, 30_000)
afterAll(() => dispose?.())

const HOST = 'http://localhost'
const call = (path: string, init: RequestInit = {}) =>
  app.fetch(new Request(HOST + path, { ...init, headers: { Origin: HOST, ...(init.headers as object) } }), env as any)

async function change(id: string, set: ItemPatch, bodyRev = 0, client = 'laptop') {
  const response = await call('/api/changes', { method: 'POST', body: JSON.stringify({ changes: [{ id, set, bodyRev, client }] }) })
  return ((await response.json()) as any).results[0]
}
async function send(...ops: Op[]) {
  const changes = ops.map((op) => ({ ...op, bodyRev: 0, client: 'laptop' }))
  return ((await (await call('/api/changes', { method: 'POST', body: JSON.stringify({ changes }) })).json()) as any).results
}
const sync = async (since = 0) => (await (await call(`/api/sync?since=${since}`)).json()) as any
const newId = () => crypto.randomUUID()

describe('items', () => {
  it('creates, changes and syncs only what is new', async () => {
    const id = newId()
    expect((await change(id, { type: 'task', title: 'Buy a domain' })).item).toMatchObject({ status: 'todo', rev: 1 })
    const { seq } = await sync()
    expect((await sync(seq)).items).toEqual([])
    const done = await change(id, { status: 'done' })
    expect(done.item.completed_at).toBeTruthy()
    expect((await sync(seq)).items).toMatchObject([{ id, status: 'done' }])
    expect((await change(id, { status: 'todo' })).item.completed_at).toBeNull()
  })

  it('tells other devices about deletes, and can undo them', async () => {
    const id = newId()
    await change(id, { type: 'note', title: 'x' })
    const { seq } = await sync()
    await change(id, { deleted: true })
    expect((await sync(seq)).items[0].deleted_at).toBeTruthy()
    expect((await sync()).items.some((item: any) => item.id === id)).toBe(false)
    expect((await change(id, { deleted: false })).item.deleted_at).toBeNull()
  })

  it('keeps the title and body when a note becomes a task and back', async () => {
    const id = newId()
    await change(id, { type: 'note', title: 't', body: 'b' })
    expect((await change(id, { type: 'task' })).item).toMatchObject({ title: 't', body: 'b', status: 'todo' })
    expect((await change(id, { type: 'note' })).item).toMatchObject({ title: 't', body: 'b', status: null })
  })

  it('marks tasks as milestones, and never projects', async () => {
    const [id, project] = [newId(), newId()]
    expect((await change(id, { type: 'task', title: 'Launch' })).item.milestone).toBe(false)
    const { seq } = await sync()
    await change(id, { milestone: true })
    expect((await sync(seq)).items).toMatchObject([{ id, milestone: true }])
    await change(id, { type: 'note' })
    expect((await change(id, { type: 'task' })).item.milestone).toBe(true)
    expect((await change(id, { milestone: 1 } as any)).error).toMatch(/Invalid milestone/)
    expect((await change(project, { type: 'project', milestone: true })).item.milestone).toBe(false)
  })

  it('refuses what the spec refuses', async () => {
    const id = newId()
    await change(id, { type: 'task', start_date: '2027-01-10' })
    expect((await change(id, { due_date: '2027-01-09' })).error).toMatch(/due date/)
    expect((await change(id, { project_id: newId() })).error).toMatch(/project/)
    expect((await change(id, { type: 'project' })).error).toBeTruthy()
    expect((await change(id, { rev: 9 } as any)).error).toMatch(/Unknown/)
    expect((await change(id, { body: 'x'.repeat(1_600_000) })).error).toMatch(/too long/)
    expect((await change(newId(), { title: 'no type' })).error).toBeTruthy()
  })
})

describe('the same note changed on two devices', () => {
  it('keeps both versions', async () => {
    const id = newId()
    const created = await change(id, { type: 'note', body: 'start' })
    const base = created.item.body_rev
    await change(id, { body: 'from desktop' }, base, 'desktop')
    const second = await change(id, { body: 'from laptop' }, base, 'laptop')
    expect(second).toMatchObject({ conflict: true, item: { body: 'from laptop' } })
    const kept = (await sync()).conflicts.filter((c: any) => c.item_id === id)
    expect(kept).toMatchObject([{ body: 'from desktop' }])
    await call(`/api/conflicts/${kept[0].id}`, { method: 'DELETE' })
    expect((await sync()).conflicts.some((c: any) => c.item_id === id)).toBe(false)
  })

  it('does not call a resend or a property change a conflict', async () => {
    const id = newId()
    const base = (await change(id, { type: 'note', body: 'a' })).item.body_rev
    await change(id, { body: 'ab' }, base)
    expect((await change(id, { body: 'abc' }, base)).conflict).toBe(false)
    expect((await change(id, { title: 'new' }, base, 'desktop')).conflict).toBe(false)
  })

  it('loses nothing when many writes arrive at once', async () => {
    const id = newId()
    const base = (await change(id, { type: 'note', body: 'start' })).item.body_rev
    const texts = ['one', 'two', 'three', 'four']
    await Promise.all(texts.map((body) => change(id, { body }, base, body)))
    const state = await sync()
    const all = [state.items.find((i: any) => i.id === id).body, ...state.conflicts.filter((c: any) => c.item_id === id).map((c: any) => c.body)]
    for (const text of texts) expect(all).toContain(text)
  })
})

describe('links', () => {
  const link = (from_id: string, to_id: string, kind: 'then' | 'related' = 'then', id = newId()): Op => ({ of: 'link', id, set: { from_id, to_id, kind } })
  async function setup() {
    const [p, a, b, c, n] = Array.from({ length: 5 }, newId)
    await change(p, { type: 'project', title: 'P' })
    for (const [id, title] of [[a, 'A'], [b, 'B'], [c, 'C']]) await change(id, { type: 'task', title, project_id: p })
    await change(n, { type: 'note', title: 'N', project_id: p })
    return { p, a, b, c, n }
  }

  it('saves, syncs, removes and restores links and junctions', async () => {
    const { p, a, b, c } = await setup()
    const { seq } = await sync()
    const j = newId()
    const out = link(j, c)
    const results = await send({ of: 'junction', id: j, set: { project_id: p, x: 1, y: 2 } }, link(a, j), link(b, j), out)
    expect(results.every((r: any) => !r.error)).toBe(true)
    let state = await sync(seq)
    expect(state.junctions).toMatchObject([{ id: j, project_id: p, x: 1, y: 2 }])
    expect(state.links).toHaveLength(3)
    await send({ of: 'link', id: out.id, set: { deleted: true } })
    expect((await sync(state.seq)).links).toMatchObject([{ id: out.id }])
    expect((await sync()).links.some((l: any) => l.id === out.id)).toBe(false)
    expect((await send({ of: 'link', id: out.id, set: { deleted: false } }))[0].link.deleted_at).toBeNull()
  })

  it('keeps links of something made and deleted in one go, for undo', async () => {
    const { p, a, b } = await setup()
    const j = newId()
    const results = await send({ of: 'junction', id: j, set: { project_id: p, deleted: true } }, link(a, j), link(j, b))
    expect(results.every((r: any) => !r.error)).toBe(true)
    await send({ of: 'junction', id: j, set: { deleted: false } })
    expect((await sync()).links.filter((l: any) => [l.from_id, l.to_id].includes(j))).toHaveLength(2)
    expect((await send(link(a, newId())))[0].error).toMatch(/no longer exists/)
  })

  it('reverses a link', async () => {
    const { a, b } = await setup()
    const one = link(a, b)
    await send(one)
    expect((await send({ of: 'link', id: one.id, set: { from_id: b, to_id: a } }))[0].link).toMatchObject({ from_id: b, to_id: a })
  })

  it('refuses loops, repeats and links a note cannot have', async () => {
    const { a, b, c, n } = await setup()
    await send(link(a, b), link(b, c))
    expect((await send(link(c, a)))[0].error).toBe('This would make a loop: A → B → C → A.')
    expect((await send(link(a, b)))[0].error).toMatch(/already/)
    expect((await send(link(a, n)))[0].error).toMatch(/Notes/)
    expect((await send(link(n, a, 'related')))[0].link).toBeTruthy()
    expect((await send(link(a, n, 'related')))[0].error).toMatch(/already/)
    expect((await send({ of: 'link', id: newId(), set: { from_id: a, to_id: b, kind: 'maybe' as any } }))[0].error).toBeTruthy()
  })

  it('stores a link only once when two devices add it together', async () => {
    const { a, b } = await setup()
    const results = await Promise.all([1, 2, 3].map(() => send(link(a, b))))
    expect(results.filter(([r]) => r.link)).toHaveLength(1)
  })
})

describe('files', () => {
  const upload = (item: string, name: string, type: string, body: BodyInit) =>
    call(`/api/attachments?item=${item}&name=${encodeURIComponent(name)}`, { method: 'POST', body, headers: { 'Content-Type': type } })

  it('stores pictures inline and everything else as a download', async () => {
    const id = newId()
    await change(id, { type: 'note' })
    const picture = ((await (await upload(id, 'a.png', 'image/png', 'png')).json()) as any).attachment
    const shown = await call(`/api/files/${picture.id}`)
    expect(shown.headers.get('Content-Type')).toBe('image/png')
    expect(await shown.text()).toBe('png')
    for (const type of ['image/svg+xml', 'text/html']) {
      const file = ((await (await upload(id, "é'\"\r\n.x", type, '<script>')).json()) as any).attachment
      const response = await call(`/api/files/${file.id}`)
      expect(response.headers.get('Content-Disposition')).toMatch(/^attachment/)
      expect(response.headers.get('Content-Type')).toBe('application/octet-stream')
      await response.arrayBuffer()
    }
  })

  it('refuses files over 25 MB', async () => {
    const id = newId()
    await change(id, { type: 'note' })
    expect((await upload(id, 'big', 'application/zip', new Uint8Array(25 * 1024 * 1024 + 1))).status).toBe(413)
  })
})

describe('sign-in', () => {
  const issuer = 'https://team.example'
  const host = 'https://dianote.example'
  const settings = () => ({ ...env, DB: env.DB, FILES: env.FILES, ACCESS_TEAM_DOMAIN: issuer, ACCESS_AUD: 'aud', ALLOWED_EMAIL: 'me@example.com' })
  const get = (token?: string, config: any = settings()) =>
    app.fetch(new Request(`${host}/api/sync`, { headers: token ? { 'Cf-Access-Jwt-Assertion': token } : {} }), config)

  it('lets in only a valid Access login for the right address', async () => {
    const { publicKey, privateKey } = await generateKeyPair('RS256')
    const stranger = await generateKeyPair('RS256')
    const jwk = { ...(await exportJWK(publicKey)), kid: 'k', alg: 'RS256' }
    vi.stubGlobal('fetch', async () => Response.json({ keys: [jwk] }))
    const token = (email: string, { key = privateKey, aud = 'aud', exp = '1h' } = {}) =>
      new SignJWT({ email }).setProtectedHeader({ alg: 'RS256', kid: 'k' }).setIssuer(issuer).setAudience(aud).setIssuedAt().setExpirationTime(exp).sign(key)
    const good = await token('me@example.com')
    expect((await get(good)).status).toBe(200)
    expect((await get()).status).toBe(403)
    expect((await get('nonsense')).status).toBe(403)
    expect((await get(await token('other@example.com'))).status).toBe(403)
    expect((await get(await token('me@example.com', { aud: 'other' }))).status).toBe(403)
    expect((await get(await token('me@example.com', { exp: '-1h' }))).status).toBe(403)
    expect((await get(await token('me@example.com', { key: stranger.privateKey }))).status).toBe(403)
    expect((await get(good, env)).status, 'nothing configured').toBe(403)
    vi.unstubAllGlobals()
  })

  it('refuses changes sent from other websites', async () => {
    const response = await call('/api/changes', { method: 'POST', body: '{"changes":[]}', headers: { Origin: 'https://evil.example' } })
    expect(response.status).toBe(403)
  })
})

import { expect, type Page, test } from '@playwright/test'

export const unique = (name: string) => `${name} ${Math.random().toString(36).slice(2, 8)}`
export const body = (page: Page) => page.getByRole('textbox', { name: 'Body' })
export const saved = (page: Page) => expect(page.getByRole('button', { name: 'Saved', exact: true })).toBeVisible()
export const items = async (page: Page) => (await (await page.request.get('/api/sync')).json()).items as any[]
export const find = async (page: Page, title: string) => (await items(page)).find((item) => item.title === title)
export const property = (page: Page, name: string) => page.getByRole('button', { name: `${name}: change` })

export async function create(page: Page, title: string, type: 'Note' | 'Task' | 'Project' = 'Note') {
  await page.keyboard.press('c')
  const dialog = page.getByRole('dialog', { name: 'New item' })
  await dialog.getByLabel('Title').fill(title)
  await dialog.getByText(type, { exact: true }).click()
  await dialog.getByRole('button', { name: 'Create and open' }).click()
  if (type === 'Project') await expect(page.getByRole('heading', { name: title })).toBeVisible()
  else await expect(page.getByRole('textbox', { name: 'Title' })).toHaveValue(title)
}

/** Adds items straight to the server, for tests that start from existing work. */
export async function seed(page: Page, ops: object[]) {
  for (let i = 0; i < ops.length; i += 100) {
    const changes = ops.slice(i, i + 100).map((op) => ({ ...op, bodyRev: 0, client: 'seed' }))
    const response = await page.request.post('/api/changes', { headers: { Origin: 'http://localhost:5199' }, data: { changes } })
    const { results } = await response.json()
    expect(results.filter((r: any) => r.error)).toEqual([])
  }
}
export const id = () => crypto.randomUUID()
export const then = (from_id: string, to_id: string) => ({ of: 'link', id: id(), set: { from_id, to_id, kind: 'then' } })

/** A project holding tasks with these titles. Returns their ids. */
export async function seedProject(page: Page, titles: string[], links: [number, number][] = []) {
  const project = id()
  const name = unique('Project')
  const tasks = titles.map(() => id())
  await seed(page, [
    { id: project, set: { type: 'project', title: name } },
    ...titles.map((title, i) => ({ id: tasks[i], set: { type: 'task', title, project_id: project } })),
    ...links.map(([a, b]) => then(tasks[a], tasks[b])),
  ])
  return { project, name, tasks }
}

export function openInbox() {
  test.beforeEach(async ({ page }) => {
    page.on('pageerror', (error) => { throw error })
    await page.goto('/inbox')
    await expect(page.getByRole('heading', { name: 'Inbox' })).toBeVisible()
  })
}

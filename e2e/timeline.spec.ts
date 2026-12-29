import { expect, type Page, test } from '@playwright/test'
import { items, openInbox, seed, seedProject, then, unique } from './helpers'

openInbox()

const day = (offset: number) => {
  const date = new Date()
  date.setDate(date.getDate() + offset)
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((n) => String(n).padStart(2, '0')).join('-')
}
const row = (page: Page, id: string) => page.locator(`.timeline li[data-id="${id}"]`)

test('shows a project over time, in order, and changes nothing', async ({ page }) => {
  const titles = ['Third', 'First', 'Second', 'Skipped'].map(unique)
  const { project, tasks } = await seedProject(page, titles, [[1, 2], [2, 0]])
  const elsewhere = await seedProject(page, [unique('Outside')])
  await seed(page, [
    { id: tasks[1], set: { start_date: day(-2), due_date: day(3) } },
    { id: tasks[2], set: { due_date: day(8) } },
    { id: tasks[3], set: { status: 'skipped' } },
    then(elsewhere.tasks[0], tasks[0]),
  ])
  await page.goto(`/project/${project}`)
  await page.getByRole('link', { name: 'Timeline' }).click()
  await expect(row(page, tasks[1])).toContainText('6 d')
  await expect(row(page, tasks[2])).toContainText('~5 d')
  await expect(row(page, elsewhere.tasks[0])).toContainText(elsewhere.name)
  await expect(row(page, tasks[3])).toHaveCount(0)
  const order = await page.locator('.timeline li').evaluateAll((list) => list.map((li) => li.getAttribute('data-id')))
  expect(order.filter((id) => (tasks as string[]).includes(id!))).toEqual([tasks[1], tasks[2], tasks[0]])
  expect(order.indexOf(elsewhere.tasks[0])).toBeLessThan(order.indexOf(tasks[0]))
  await expect(page.locator('.step')).toHaveCount(3)
  await expect(page.locator('.step.clash')).toHaveCount(0)
  await expect(page.locator('.today-line')).toBeInViewport()

  // Each bar begins after the one before it ends, and today is inside the first.
  const box = async (id: string) => (await row(page, id).locator('.bar').boundingBox())!
  const [a, b, c] = [await box(tasks[1]), await box(tasks[2]), await box(tasks[0])]
  expect(b.x).toBeGreaterThanOrEqual(a.x + a.width - 1)
  expect(c.x).toBeGreaterThanOrEqual(b.x + b.width - 1)
  const line = (await page.locator('.today-line').boundingBox())!
  expect(line.x).toBeGreaterThan(a.x)
  expect(line.x).toBeLessThan(a.x + a.width)

  // Read-only: no shortcuts, no dragging.
  const before = JSON.stringify((await items(page)).filter((i) => i.project_id === project))
  await row(page, tasks[1]).hover()
  await page.keyboard.press('s')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.keyboard.press('Delete')
  for (const name of ['Weeks', 'Months']) {
    await page.getByText(name, { exact: true }).click()
    await expect(page.locator('.today-line')).toBeInViewport()
  }
  expect(JSON.stringify((await items(page)).filter((i) => i.project_id === project))).toBe(before)
  await row(page, tasks[1]).getByRole('link').click()
  await expect(page.getByRole('textbox', { name: 'Title' })).toHaveValue(titles[1])
})

test('marks late work and clashing dates', async ({ page }) => {
  const { project, tasks } = await seedProject(page, ['Late', 'Clash'].map(unique), [[0, 1]])
  await seed(page, [{ id: tasks[0], set: { start_date: day(-6), due_date: day(-3) } }, { id: tasks[1], set: { start_date: day(-1), due_date: day(4) } }])
  await page.goto(`/project/${project}/timeline`)
  await expect(row(page, tasks[0]).locator('.bar-late')).toBeVisible()
  await expect(row(page, tasks[0]).getByRole('link')).toHaveAttribute('title', /3 days overdue/)
  await expect(page.locator('.step.clash')).toHaveCount(1)
})

test('the Overview shows links between projects, and all projects over time', async ({ page }) => {
  const [a, b, c] = [await seedProject(page, [unique('Logo')]), await seedProject(page, [unique('Site'), unique('Launch')]), await seedProject(page, [unique('Party')])]
  await seed(page, [then(a.tasks[0], b.tasks[0]), then(b.tasks[1], c.tasks[0]), then(b.project, c.project)])
  await page.goto('/overview')
  const edge = page.locator(`.react-flow__edge[data-id="inside ${a.project} ${b.project}"]`)
  await expect(edge).toContainText('1 link')
  await expect(page.locator(`.react-flow__edge[data-id="inside ${b.project} ${c.project}"]`)).toHaveCount(1)
  // It is no then link: the project itself is still ready.
  await expect(page.locator('.react-flow__node', { hasText: b.name })).toContainText('Ready')
  await edge.locator('.react-flow__edge-textwrapper, .react-flow__edge-text').first().click({ force: true })
  const list = page.getByRole('dialog', { name: 'Links between these projects' })
  await expect(list.getByRole('link')).toHaveCount(2)
  // Delete does nothing to it.
  await page.keyboard.press('Delete')
  await expect(edge).toHaveCount(1)

  await page.getByRole('link', { name: 'Timeline' }).click()
  await expect(row(page, a.project)).toContainText('0/1')
  await expect(page.locator(`.step.soft[data-from="${a.project}"][data-to="${b.project}"]`)).toHaveCount(1)
  await expect(page.locator(`.step:not(.soft)[data-from="${b.project}"][data-to="${c.project}"]`)).toHaveCount(1)
  await row(page, b.project).getByRole('link').click()
  await expect(page).toHaveURL(new RegExp(`/project/${b.project}/timeline`))
  await page.locator('.crumb').click()
  await expect(page).toHaveURL(/overview\/timeline/)
})

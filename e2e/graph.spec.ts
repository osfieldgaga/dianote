import { expect, type Locator, type Page, test } from '@playwright/test'
import { body, find, id, items, openInbox, property, saved, seed, seedProject, unique } from './helpers'

openInbox()

const box = (page: Page, title: string) => page.locator('.react-flow__node', { hasText: title })
const arrows = (page: Page) => page.locator('.react-flow__edge')
const sync = async (page: Page) => (await page.request.get('/api/sync')).json()
const thenPairs = async (page: Page, ids: string[]) => {
  const { links } = await sync(page)
  return links.filter((l: any) => l.kind === 'then' && ids.includes(l.from_id) && ids.includes(l.to_id)).map((l: any) => [ids.indexOf(l.from_id), ids.indexOf(l.to_id)]).sort()
}
async function rect(target: Locator) {
  const area = (await target.boundingBox())!
  return { ...area, cx: area.x + area.width / 2, cy: area.y + area.height / 2, bottom: area.y + area.height }
}
/** Pulls an arrow from the bottom edge of a box to a point. */
async function pull(page: Page, from: Locator, x: number, y: number) {
  const area = await rect(from)
  await from.hover()
  await page.mouse.move(area.cx, area.bottom)
  await page.mouse.down()
  await page.mouse.move(area.cx + 5, area.bottom + 12, { steps: 3 })
  await page.mouse.move(x, y, { steps: 6 })
  await page.mouse.up()
}
/** Tasks at fixed places, so tests can point at them. */
async function open(page: Page, titles: string[], links: [number, number][], places: [number, number][]) {
  const made = await seedProject(page, titles, links)
  await seed(page, places.map(([x, y], i) => ({ id: made.tasks[i], set: { x, y } })))
  await page.goto(`/project/${made.project}/graph`)
  await expect(box(page, titles[0])).toBeVisible()
  await page.waitForTimeout(250) // The first zoom to fit.
  return made
}

test('creates and links boxes by hand', async ({ page }) => {
  const [a, b, c, d] = ['Plan', 'Build', 'Launch', 'Loose'].map(unique)
  const { project, tasks } = await open(page, [a, b], [], [[0, 0], [300, 200]])
  const target = await rect(box(page, b))
  await pull(page, box(page, a), target.cx, target.cy)
  await expect(arrows(page)).toHaveCount(1)
  await expect(box(page, b)).toContainText('Blocked by 1')
  await expect.poll(() => thenPairs(page, tasks)).toEqual([[0, 1]])

  // A loop is refused.
  const first = await rect(box(page, a))
  await pull(page, box(page, b), first.cx, first.cy)
  await expect(page.getByText('This would make a loop')).toBeVisible()
  await expect(arrows(page)).toHaveCount(1)

  // Pull into empty space: the next task, already linked.
  await pull(page, box(page, b), target.cx - 260, target.bottom + 90)
  await expect(page.getByPlaceholder('New task')).toBeFocused()
  await page.keyboard.type(c)
  await page.keyboard.press('Enter')
  await expect(box(page, c)).toContainText('Blocked by 1')
  await expect(arrows(page)).toHaveCount(2)

  // Double-click empty space: a task on its own.
  await page.mouse.dblclick(target.x + target.width + 120, target.y - 130)
  await expect(page.getByPlaceholder('New task')).toBeFocused()
  await page.keyboard.type(d)
  await page.keyboard.press('Enter')
  await expect(box(page, d)).toContainText('Ready')
  await expect.poll(async () => (await find(page, d))?.project_id).toBe(project)
  await page.keyboard.press('ControlOrMeta+z')
  await expect(box(page, d)).toHaveCount(0)
  // Undoing the linked box takes its link away too.
  await page.keyboard.press('ControlOrMeta+z')
  await expect(box(page, c)).toHaveCount(0)
  await expect(arrows(page)).toHaveCount(1)
})

test('saves dragged positions, and Tidy can be undone', async ({ page }) => {
  const titles = ['One', 'Two', 'Three'].map(unique)
  const { tasks } = await open(page, titles, [[0, 1], [1, 2]], [[0, 300], [260, 100], [520, 0]])
  const before = await find(page, titles[0])
  const start = await rect(box(page, titles[0]))
  await page.mouse.move(start.cx, start.cy)
  await page.mouse.down()
  await page.mouse.move(start.cx - 60, start.cy - 40, { steps: 5 })
  await page.mouse.up()
  await expect.poll(async () => (await find(page, titles[0])).x).toBeLessThan(-20)
  const moved = await find(page, titles[0])
  // Moving a box says nothing about the work, so the note is not "changed".
  expect(moved.updated_at).toBe(before.updated_at)
  expect(await thenPairs(page, tasks)).toEqual([[0, 1], [1, 2]])
  await page.reload()
  await expect(box(page, titles[0])).toBeVisible()
  expect((await find(page, titles[0])).x).toBe(moved.x)

  await page.getByRole('button', { name: 'Tidy' }).click()
  const ys = async () => { const all = await items(page); return tasks.map((t) => all.find((i) => i.id === t).y) }
  await expect.poll(async () => { const [a, b, c] = await ys(); return a < b && b < c }).toBe(true)
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect.poll(async () => await ys()).toEqual([moved.y, 100, 0])
})

test('merges links in a junction, and removes it again', async ({ page }) => {
  const titles = ['Left', 'Right', 'End'].map(unique)
  const { tasks } = await open(page, titles, [[0, 2]], [[0, 0], [300, 0], [0, 300]])
  const [left, end] = [await rect(box(page, titles[0])), await rect(box(page, titles[2]))]
  await pull(page, box(page, titles[1]), left.cx, (left.bottom + end.y) / 2)
  const junction = page.locator('.react-flow__node-junction')
  await expect(junction).toHaveCount(1)
  await expect(arrows(page)).toHaveCount(3)
  await expect(box(page, titles[2])).toContainText('Blocked by 2')
  await expect(box(page, titles[2]).locator('.box')).toHaveAttribute('title', new RegExp(`Blocked by .*${titles[0]}.*`))

  // A second way out is refused.
  const right = await rect(box(page, titles[1]))
  const dot = await rect(junction)
  await junction.hover()
  await page.mouse.move(dot.cx, dot.bottom)
  await page.mouse.down()
  await page.mouse.move(right.cx, right.cy, { steps: 6 })
  await page.mouse.up()
  await expect(page.getByText('A junction leads to one item only.')).toBeVisible()

  await junction.click()
  await page.keyboard.press('Delete')
  await page.getByRole('button', { name: 'Delete and join' }).click()
  await expect(junction).toHaveCount(0)
  await expect.poll(() => thenPairs(page, tasks)).toEqual([[0, 2], [1, 2]])
  await page.keyboard.press('ControlOrMeta+z')
  await expect(junction).toHaveCount(1)
  await expect(arrows(page)).toHaveCount(3)
  await expect.poll(() => thenPairs(page, tasks)).toEqual([])
})

test('changes, reverses and deletes a link by clicking it', async ({ page }) => {
  const titles = ['Up', 'Down'].map(unique)
  const { tasks } = await open(page, titles, [[0, 1]], [[0, 0], [0, 250]])
  const click = async () => {
    const [up, down] = [await rect(box(page, titles[0])), await rect(box(page, titles[1]))]
    await page.mouse.click(up.cx, (up.bottom + down.y) / 2)
  }
  await click()
  await page.getByRole('menuitem', { name: 'Reverse' }).click()
  await expect.poll(() => thenPairs(page, tasks)).toEqual([[1, 0]])
  await click()
  await page.getByRole('menuitem', { name: 'Change to related' }).click()
  await expect(page.locator('.arrow-related')).toHaveCount(1)
  await expect(box(page, titles[0])).toContainText('Ready')
  await page.keyboard.press('ControlOrMeta+z')
  await expect.poll(() => thenPairs(page, tasks)).toEqual([[1, 0]])
  await click()
  await page.getByRole('menuitem', { name: 'Delete link' }).click()
  await expect(arrows(page)).toHaveCount(0)
})

test('shows every state, places new items, hides what you ask, and opens pages', async ({ page }) => {
  const titles = ['Todo', 'Doing', 'Done', 'Skipped', 'Cancelled'].map(unique)
  const note = unique('Idea')
  const { project, tasks } = await seedProject(page, titles)
  await seed(page, [
    ...['todo', 'doing', 'done', 'skipped', 'cancelled'].map((status, i) => ({ id: tasks[i], set: { status } })),
    { id: id(), set: { type: 'note', title: note, project_id: project } },
  ])
  await page.goto(`/project/${project}`)
  await page.getByRole('link', { name: 'Graph', exact: true }).click()
  for (const [i, text] of ['Ready', 'Doing', 'Done', 'Skipped', 'Cancelled'].entries()) await expect(box(page, titles[i])).toContainText(text)
  // Places were chosen for all of them, and saved.
  await expect.poll(async () => (await items(page)).filter((i) => i.project_id === project && i.x === null).length).toBe(0)
  await page.getByRole('button', { name: 'Hide skipped and cancelled' }).click()
  await expect(box(page, titles[3])).toHaveCount(0)
  await page.getByRole('button', { name: 'Hide notes' }).click()
  await expect(box(page, note)).toHaveCount(0)
  await page.getByRole('button', { name: 'Hide notes' }).click()
  await expect(box(page, note)).toBeVisible()

  // Shortcuts act on the selected box.
  await box(page, titles[0]).click()
  await page.keyboard.press('s')
  await page.keyboard.type('doing')
  await page.keyboard.press('Enter')
  await expect(box(page, titles[0])).toContainText('Doing')
  await box(page, note).dblclick()
  await expect(body(page)).toBeVisible()
  await expect(property(page, 'Type')).toHaveText('Note')
  await saved(page)
})

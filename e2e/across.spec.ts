import { expect, type Page, test } from '@playwright/test'
import { id, items, openInbox, property, saved, seed, seedProject, then, unique } from './helpers'

openInbox()

const box = (page: Page, title: string) => page.locator('.react-flow__node', { hasText: title })
const links = async (page: Page, ids: string[]) =>
  ((await (await page.request.get('/api/sync')).json()).links as any[]).filter((l) => !l.deleted_at && ids.includes(l.from_id) && ids.includes(l.to_id))

test('links tasks of two projects from the graph, and shows both sides', async ({ page }) => {
  const [need, other, mine] = ['Order tiles', 'Paint walls', 'Take photos'].map(unique)
  const kitchen = await seedProject(page, [need, other])
  const site = await seedProject(page, [mine])
  await seed(page, [{ id: kitchen.tasks[0], set: { x: 700, y: 500 } }, { id: site.tasks[0], set: { x: 0, y: 0 } }])
  await page.goto(`/project/${site.project}/graph`)
  await box(page, mine).click()
  await page.keyboard.press('b')
  await page.keyboard.type(need)
  await expect(page.getByRole('option', { name: need }).first()).toContainText(kitchen.name)
  await page.keyboard.press('Enter')

  // The other task visits, with its project named. The rest of its project does not.
  await expect(box(page, need)).toContainText(kitchen.name)
  await expect(box(page, need).locator('.box-away')).toBeVisible()
  await expect(box(page, mine)).toContainText('Blocked by 1')
  await expect(page.locator('.react-flow__edge')).toHaveCount(1)
  await expect(box(page, other)).toHaveCount(0)
  await saved(page)

  // Tidy and dragging here never move it in its own project.
  await page.getByRole('button', { name: 'Tidy' }).click()
  const area = (await box(page, need).boundingBox())!
  await page.mouse.move(area.x + 60, area.y + 20)
  await page.mouse.down()
  await page.mouse.move(area.x + 200, area.y + 120, { steps: 5 })
  await page.mouse.up()
  await saved(page)
  expect((await items(page)).find((i) => i.id === kitchen.tasks[0])).toMatchObject({ x: 700, y: 500 })

  // Deleting a visitor only removes the link.
  await box(page, need).click()
  await page.keyboard.press('Delete')
  await expect(box(page, need)).toHaveCount(0)
  await expect.poll(() => links(page, [kitchen.tasks[0], site.tasks[0]])).toHaveLength(0)
  expect((await items(page)).find((i) => i.id === kitchen.tasks[0]).deleted_at).toBeNull()
  await page.keyboard.press('ControlOrMeta+z')

  // Going there shows the same link from the other side.
  await box(page, need).dblclick()
  await expect(page).toHaveURL(new RegExp(`/project/${kitchen.project}/graph`))
  await expect(box(page, mine)).toContainText(site.name)
  await expect(box(page, other)).toBeVisible()

  await page.goto('/next')
  await expect(page.locator(`.row[data-id="${site.tasks[0]}"]`)).toContainText(`Blocked by ${need} (${kitchen.name})`)
  await page.getByRole('button', { name: `Mark ${need} as done` }).click()
  await expect(page.locator('.toast').getByRole('button', { name: mine })).toBeVisible()
})

test('refuses links against the order of projects, and keeps links when a task moves', async ({ page }) => {
  const [a, b, x] = ['First', 'Second', 'Elsewhere'].map(unique)
  const one = await seedProject(page, [a, b], [[0, 1]])
  const two = await seedProject(page, [x])
  await seed(page, [then(one.project, two.project)])
  await page.goto(`/item/${one.tasks[0]}`)
  await page.getByRole('button', { name: 'Add: Comes before' }).click()
  await page.keyboard.type(x)
  await page.keyboard.press('Enter')
  await expect(page.getByText(`This would make a loop: ${a} → ${one.name} → ${two.name} → ${x} → ${a}.`)).toBeVisible()

  await page.goto(`/item/${one.tasks[1]}`)
  await property(page, 'Project').click()
  await page.keyboard.type(two.name)
  await page.keyboard.press('Enter')
  await expect(property(page, 'Project')).toHaveText(two.name)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'Comes before' })).toContainText(one.name)
  await saved(page)
  expect(await links(page, one.tasks)).toHaveLength(1)
})

test('deleting a project can join work in the projects around it', async ({ page }) => {
  const made = [await seedProject(page, [unique('Start')]), await seedProject(page, [unique('Middle')]), await seedProject(page, [unique('End')])]
  const [a, b, c] = made.map((p) => p.tasks[0])
  const junction = id()
  await seed(page, [{ of: 'junction', id: junction, set: { project_id: made[1].project, x: 0, y: 200 } }, then(a, junction), then(b, junction), then(junction, c)])
  // A junction elsewhere shows as the tasks behind it.
  await page.goto(`/project/${made[2].project}/graph`)
  await expect(page.locator('.box-away')).toHaveCount(2)
  await expect(page.locator('.react-flow__edge')).toHaveCount(2)

  await page.goto('/overview')
  await box(page, made[1].name).click()
  await page.keyboard.press('Delete')
  await page.getByRole('button', { name: 'Delete and join' }).click()
  await expect.poll(() => links(page, [a, c])).toHaveLength(1)
  await page.keyboard.press('ControlOrMeta+z')
  await expect.poll(() => links(page, [a, c])).toHaveLength(0)
  await page.goto(`/item/${c}`)
  await expect(page.getByRole('region', { name: 'Comes before' }).getByRole('listitem')).toHaveCount(2)
})

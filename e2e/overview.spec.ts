import { expect, test } from '@playwright/test'
import { find, id, openInbox, saved, seed, seedProject, then, unique } from './helpers'

openInbox()

test('shows projects, what each waits on, and goes in and out', async ({ page }) => {
  const [ta, tb] = ['Paint', 'Move in'].map(unique)
  const first = await seedProject(page, [ta])
  const second = await seedProject(page, [tb])
  await seed(page, [then(first.project, second.project)])
  await page.goto('/overview')
  const box = (name: string) => page.locator('.react-flow__node', { hasText: name })
  await expect(box(first.name)).toContainText('0 of 1 done')
  await expect(box(second.name)).toContainText('Blocked by 1')
  // Tasks are never shown on this level.
  await expect(box(ta)).toHaveCount(0)

  // Everything in a blocked project is grayed out, with the reason.
  await box(second.name).dblclick()
  await expect(page).toHaveURL(new RegExp(`/project/${second.project}/graph`))
  await expect(box(tb)).toContainText('Project blocked')
  await page.goto('/next')
  await expect(page.locator(`.row[data-id="${second.tasks[0]}"]`)).toContainText(`Project blocked by ${first.name}`)
  await page.goto(`/project/${second.project}/graph`)
  await page.locator('.crumb').click()
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible()

  // Finishing the first project unlocks the second.
  await box(first.name).click()
  await page.keyboard.press('s')
  await page.keyboard.type('done')
  await page.keyboard.press('Enter')
  await expect(page.locator('.toast')).toContainText(second.name)
  await expect(box(second.name)).toContainText('Ready')
})

test('creates projects on the overview, and keeps junctions there', async ({ page }) => {
  const name = unique('New project')
  await page.getByRole('link', { name: 'Overview' }).click()
  await page.getByRole('button', { name: 'Project', exact: true }).click()
  await expect(page.getByPlaceholder('New project')).toBeFocused()
  await page.keyboard.type(name)
  await page.keyboard.press('Enter')
  await expect(page.locator('.react-flow__node', { hasText: name })).toBeVisible()
  await expect(page.locator('.project-links').getByText(name)).toBeVisible()
  await expect.poll(async () => (await find(page, name))?.type).toBe('project')

  const [a, b, c] = [await seedProject(page, []), await seedProject(page, []), await seedProject(page, [])]
  const junction = id()
  await seed(page, [{ of: 'junction', id: junction, set: { project_id: null, x: 0, y: -400 } }, then(a.project, junction), then(b.project, junction), then(junction, c.project)])
  await page.reload()
  await expect(page.locator('.react-flow__node', { hasText: c.name })).toContainText('Blocked by 2')
  await expect(page.locator(`.react-flow__node-junction[data-id="${junction}"]`)).toHaveCount(1)
  await saved(page)
})

test('deletes a selected project only with its contents named, and undo restores it', async ({ page }) => {
  const made = await seedProject(page, [unique('Inside')])
  await page.goto('/overview')
  const box = page.locator('.react-flow__node', { hasText: made.name })
  await box.click()
  await page.keyboard.press('Delete')
  await expect(page.locator('.toast')).toContainText('1 item inside it')
  await expect(box).toHaveCount(0)
  await page.keyboard.press('ControlOrMeta+z')
  await expect(box).toContainText('0 of 1 done')
  await saved(page)
})

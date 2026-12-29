import { expect, test } from '@playwright/test'
import { find, openInbox, property, saved, seed, seedProject, unique } from './helpers'

openInbox()

test('a milestone is blue on the graph, filled when done, and a diamond on the timeline', async ({ page }) => {
  const titles = ['Design', 'Prototype', 'Results'].map(unique)
  const { project, tasks } = await seedProject(page, titles, [[0, 1], [1, 2]])
  await seed(page, [{ id: tasks[1], set: { milestone: true } }, { id: tasks[2], set: { due_date: '2099-01-10' } }])

  await page.goto(`/item/${tasks[2]}`)
  await property(page, 'Milestone').click()
  await expect(property(page, 'Milestone')).toContainText('Yes')
  await saved(page)
  expect((await find(page, titles[2])).milestone).toBe(true)

  await page.goto(`/project/${project}/graph`)
  const box = (i: number) => page.locator('.react-flow__node', { hasText: titles[i] })
  const colour = (i: number, name: string) => box(i).locator('.box').evaluate((el, name) => getComputedStyle(el).getPropertyValue(name), name)
  const blue = 'rgb(36, 87, 179)'
  expect(await colour(0, 'border-top-color')).not.toBe(blue)
  expect(await colour(1, 'border-top-color')).toBe(blue)
  expect(await colour(1, 'background-color')).not.toBe(blue)

  // The shortcut works on a selected box, and can be undone.
  await box(0).click()
  await page.keyboard.press('Shift+M')
  await expect(box(0).locator('.box-milestone')).toBeVisible()
  await page.keyboard.press('Control+z')
  await expect(box(0).locator('.box-milestone')).toHaveCount(0)

  await seed(page, [{ id: tasks[0], set: { status: 'done' } }, { id: tasks[1], set: { status: 'done' } }])
  await page.reload()
  await expect(box(1)).toContainText('Done')
  expect(await colour(1, 'background-color')).toBe(blue)

  await page.goto(`/project/${project}/timeline`)
  const row = (id: string) => page.locator(`.timeline li[data-id="${id}"]`)
  await expect(row(tasks[0]).locator('.diamond')).toHaveCount(0)
  await expect(row(tasks[1]).locator('.diamond-done')).toHaveCount(1)
  await expect(row(tasks[2]).locator('.diamond')).toHaveAttribute('title', /^Milestone: Results .*, due /)
  await page.goto('/overview/timeline')
  await expect(row(project).locator('.diamond')).toHaveCount(2)
})

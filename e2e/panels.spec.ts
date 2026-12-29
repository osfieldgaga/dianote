import { expect, test } from '@playwright/test'
import { body, create, find, openInbox, seedProject, unique } from './helpers'

openInbox()

test('hides both side panels while writing, and remembers it', async ({ page }) => {
  const sidebar = page.getByRole('navigation', { name: 'Main' })
  const details = page.getByRole('complementary', { name: 'Properties' })
  const title = unique('Small window')
  await create(page, title)
  await body(page).click()
  await page.keyboard.type('one ')
  // The cursor stays in the text, whether by mouse or keyboard.
  await page.getByRole('button', { name: 'Hide sidebar' }).click()
  await page.keyboard.type('two ')
  await page.getByRole('button', { name: 'Hide details' }).click()
  await page.keyboard.type('three')
  await expect(body(page)).toHaveText('one two three')
  await expect(sidebar).toHaveCount(0)
  await expect(details).toHaveCount(0)
  await expect.poll(async () => (await find(page, title))?.body).toBe('one two three')

  await page.setViewportSize({ width: 380, height: 520 })
  await page.reload()
  await expect(body(page)).toHaveText('one two three')
  await expect(sidebar).toHaveCount(0)
  await expect(details).toHaveCount(0)
  // The text gets nearly all of the window, and nothing sticks out.
  expect((await body(page).boundingBox())!.width).toBeGreaterThan(320)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(380)

  await body(page).click()
  await page.keyboard.press('ControlOrMeta+\\')
  await expect(sidebar).toBeVisible()
  await page.keyboard.press('ControlOrMeta+Shift+\\')
  await expect(details).toBeVisible()
  await page.keyboard.press('ControlOrMeta+\\')
  await expect(sidebar).toHaveCount(0)
  await page.getByRole('button', { name: 'Show sidebar' }).click()
  await expect(sidebar).toBeVisible()
})

test('trouble with saving shows without the sidebar, and pages fit a small window', async ({ page, context }) => {
  const { project } = await seedProject(page, [unique('A task with quite a long name')])
  await page.getByRole('button', { name: 'Hide sidebar' }).click()
  await page.setViewportSize({ width: 420, height: 560 })
  for (const path of ['/next', `/project/${project}`, `/project/${project}/graph`, `/project/${project}/timeline`, '/overview']) {
    await page.goto(path)
    await expect(page.getByRole('button', { name: 'Show sidebar' })).toBeVisible()
    expect(await page.locator('header.top').evaluate((el) => el.scrollWidth - el.clientWidth), path).toBeLessThanOrEqual(0)
  }
  await page.goto('/inbox')
  await page.keyboard.press('c')
  expect(await page.locator('.create').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
  await expect(page.getByRole('button', { name: 'Create', exact: true })).toBeInViewport({ ratio: 1 })
  await page.keyboard.press('Escape')
  await context.setOffline(true)
  await create(page, unique('Offline'))
  await expect(page.getByText('No connection.')).toBeVisible()
  await context.setOffline(false)
})

test('lists the shortcuts from a button and from the ? key', async ({ page }) => {
  const list = page.getByRole('dialog', { name: 'Keyboard shortcuts' })
  await page.getByRole('button', { name: 'Keyboard shortcuts' }).click()
  await expect(list).toContainText('Go to Overview')
  // All of it can be reached, also in a small window.
  for (const width of [1000, 400]) {
    await page.setViewportSize({ width, height: 520 })
    await list.getByText('Select several boxes').scrollIntoViewIfNeeded()
    await expect(list.getByText('Select several boxes')).toBeInViewport({ ratio: 1 })
    expect(await list.locator('.shortcut-scroll').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
  }
  // Other shortcuts wait while it is open.
  await page.keyboard.press('c')
  await expect(page.getByRole('dialog')).toHaveCount(1)
  await page.keyboard.press('Escape')
  await expect(list).toHaveCount(0)

  await page.getByRole('button', { name: 'Hide sidebar' }).click()
  await page.keyboard.press('?')
  await expect(list).toBeVisible()
  await list.getByRole('button', { name: 'Close' }).click()
  await expect(list).toHaveCount(0)

  // In a note it is just a question mark.
  await create(page, unique('Question'))
  await body(page).click()
  await page.keyboard.type('Why?')
  await expect(body(page)).toHaveText('Why?')
  await expect(list).toHaveCount(0)
})

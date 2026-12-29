import { readFileSync } from 'node:fs'
import { expect, type Page, test } from '@playwright/test'
import { openInbox, seed, seedProject, unique } from './helpers'

openInbox()

async function exported(page: Page, format: 'PNG picture' | 'PDF') {
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Export', exact: true }).click()
  await page.getByRole('menuitem', { name: format }).click()
  const file = await download
  return { name: file.suggestedFilename(), data: readFileSync(await file.path()) }
}
/** Counts milestone blue in a part of the picture, given in fractions of its size. */
const blue = (page: Page, data: Buffer, left: number, right: number) => page.evaluate(async ([url, left, right]) => {
  const image = new Image()
  image.src = url
  await image.decode()
  const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height })
  const context = canvas.getContext('2d')!
  context.drawImage(image, 0, 0)
  const { data } = context.getImageData(Math.floor(image.width * left), 0, Math.floor(image.width * (right - left)), image.height)
  let count = 0
  for (let i = 0; i < data.length; i += 4) if (data[i] === 36 && data[i + 1] === 87 && data[i + 2] === 179) count++
  return count
}, [`data:image/png;base64,${data.toString('base64')}`, left, right] as const)

test('exports all of a graph and a timeline as PNG and PDF', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' })
  const { project, name, tasks } = await seedProject(page, ['Left', 'Right'].map(unique), [[0, 1]])
  // Far apart, and done milestones, so both ends of the picture hold a blue box.
  await seed(page, tasks.map((id, i) => ({ id, set: { milestone: true, status: 'done', x: i * 3000, y: i * 200 } })))
  await page.goto(`/project/${project}/graph`)
  await expect(page.locator('.react-flow__node')).toHaveCount(2)
  const before = await page.locator('.react-flow__viewport').getAttribute('style')

  const png = await exported(page, 'PNG picture')
  expect(png.name).toMatch(new RegExp(`^${name} graph [\\d-]+\\.png$`))
  expect(png.data.readUInt32BE(16)).toBeGreaterThan(6400)
  expect(await blue(page, png.data, 0, 0.1)).toBeGreaterThan(10_000)
  expect(await blue(page, png.data, 0.2, 0.8)).toBe(0)
  expect(await blue(page, png.data, 0.9, 1)).toBeGreaterThan(10_000)
  expect(await page.locator('.react-flow__viewport').getAttribute('style')).toBe(before)

  const pdf = await exported(page, 'PDF')
  const text = pdf.data.toString('latin1')
  expect(pdf.name).toMatch(/\.pdf$/)
  expect(text).toMatch(/^%PDF-1\.4/)
  // The table at the end has to point at the objects.
  const table = Number(text.match(/startxref\n(\d+)/)![1])
  expect(text.slice(table, table + 4)).toBe('xref')
  for (const [i, [, at]] of [...text.slice(table).matchAll(/(\d{10}) 00000 n/g)].entries()) expect(text.slice(Number(at))).toMatch(new RegExp(`^${i + 1} 0 obj`))

  await page.goto(`/project/${project}/timeline`)
  await expect(page.locator('.timeline li')).toHaveCount(2)
  const timeline = await exported(page, 'PNG picture')
  expect(timeline.name).toContain('timeline')
  expect(await blue(page, timeline.data, 0, 1)).toBeGreaterThan(500)
})

test('exports every box of a large graph', async ({ page }) => {
  const count = 160
  const { project, tasks } = await seedProject(page, Array.from({ length: count }, (_, i) => `Box ${i}`))
  for (let i = 0; i < count; i += 80) await seed(page, tasks.slice(i, i + 80).map((id, n) => ({ id, set: { milestone: true, status: 'done', x: ((i + n) % 10) * 250, y: Math.floor((i + n) / 10) * 250 } })))
  await page.goto(`/project/${project}/graph`)
  await expect(page.locator('.react-flow__node').first()).toBeVisible()
  // Zoom in, so that most of it is out of view and not drawn.
  for (let i = 0; i < 6; i++) await page.getByRole('button', { name: 'Zoom In' }).click()
  await expect.poll(() => page.locator('.react-flow__node').count()).toBeLessThan(count)
  const { data } = await exported(page, 'PNG picture')
  // Each box is 210 by 66, drawn at double size, less its text.
  expect(await blue(page, data, 0, 1)).toBeGreaterThan(count * 210 * 66 * 4 * 0.8)
})

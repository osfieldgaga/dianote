import { expect, it } from 'vitest'
import { type Arrow, type Box, placeNew, tidy } from '../src/graph/layout'

const box = (id: string, x: number | null = null, y: number | null = null): Box => ({ id, x, y, width: 210, height: 66 })
const then = (from: string, to: string): Arrow => ({ from, to, kind: 'then' })
const overlaps = (boxes: { x: number; y: number }[]) =>
  boxes.some((a, i) => boxes.some((b, j) => i < j && Math.abs(a.x - b.x) < 210 && Math.abs(a.y - b.y) < 66))

it('tidies from top to bottom, without overlaps', () => {
  const boxes = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'loose1', 'loose2'].map((id) => box(id))
  const at = tidy(boxes, [then('a', 'c'), then('b', 'c'), then('c', 'd'), then('e', 'd'), { from: 'f', to: 'd', kind: 'related' }, then('x', 'gone')])
  expect(at.size).toBe(9)
  expect(at.get('a')!.y).toBeLessThan(at.get('c')!.y)
  expect(at.get('c')!.y).toBeLessThan(at.get('d')!.y)
  expect(at.get('e')!.y).toBeLessThan(at.get('d')!.y)
  expect(at.get('loose1')!.y).toBeGreaterThan(at.get('d')!.y)
  expect(overlaps([...at.values()])).toBe(false)
})

it('survives a loop', () => expect(tidy([box('a'), box('b')], [then('a', 'b'), then('b', 'a')]).size).toBe(2))

it('places new boxes near what they follow, and moves nothing else', () => {
  const boxes = [box('a', 0, 0), box('b', 0, 126), ...Array.from({ length: 20 }, (_, i) => box(`n${i}`))]
  const at = placeNew(boxes, [then('a', 'n0'), then('n1', 'a')])
  expect(at.has('a')).toBe(false)
  expect(at.size).toBe(20)
  expect(at.get('n0')!.y).toBeGreaterThan(0)
  expect(at.get('n1')!.y).toBeLessThan(0)
  expect(overlaps([{ x: 0, y: 0 }, { x: 0, y: 126 }, ...at.values()])).toBe(false)
})

import { expect, it } from 'vitest'
import { formatDate, isIsoDate, parseDate } from '../shared/dates'

const monday = '2026-12-28'

it.each([
  ['today', '2026-12-28'], ['tomorrow', '2026-12-29'], ['Tom', '2026-12-29'], ['friday', '2027-01-01'], ['fri', '2027-01-01'],
  ['monday', '2027-01-04'], ['jan 15', '2027-01-15'], ['15 January', '2027-01-15'], ['Jan 15th, 2028', '2028-01-15'],
  ['dec 28', '2026-12-28'], ['dec 27', '2027-12-27'], ['feb 29', '2028-02-29'], ['in 3 days', '2026-12-31'], ['2w', '2027-01-11'],
  ['next week', '2027-01-04'], ['2027-02-03', '2027-02-03'],
])('reads %s', (text, expected) => expect(parseDate(text, monday)).toBe(expected))

it.each(['', 'soon', 'feb 30', '2027-02-30', 'jan', 'jan 0', '99', 'm'])('refuses "%s"', (text) => expect(parseDate(text, monday)).toBeNull())

it('checks and shows dates', () => {
  expect(isIsoDate('2027-2-3')).toBe(false)
  expect(formatDate('2026-12-29', monday)).toBe('Tomorrow')
  expect(formatDate('2027-01-15', monday)).toBe('Jan 15, 2027')
})

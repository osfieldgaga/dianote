/** Dates are plain days, written YYYY-MM-DD, with no time or time zone. */

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']

const pad = (n: number, width = 2) => String(n).padStart(width, '0')

function make(year: number, month: number, day: number): string | null {
  const date = new Date(Date.UTC(year, month - 1, day))
  const valid = year >= 1000 && year <= 9999 && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  return valid ? `${pad(year, 4)}-${pad(month)}-${pad(day)}` : null
}

export function isIsoDate(value: unknown): value is string {
  const match = typeof value === 'string' && /^(\d{4})-(\d\d)-(\d\d)$/.exec(value)
  return !!match && make(+match[1], +match[2], +match[3]) === value
}

/** Today on this device. */
export function today(now = new Date()): string {
  return `${pad(now.getFullYear(), 4)}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10)
}

const weekday = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay()

const find = (list: string[], word: string) => (word.length >= 3 ? list.findIndex((name) => name.startsWith(word)) : -1)

/** Reads "tomorrow", "friday", "jan 15", "in 3 days" or "2027-01-15". */
export function parseDate(input: string, from = today()): string | null {
  const text = input.trim().toLowerCase().replace(/,/g, ' ').replace(/\s+/g, ' ')
  if (!text) return null
  if (isIsoDate(text as unknown)) return text
  if ('today'.startsWith(text) && text.length >= 3) return from
  if ('tomorrow'.startsWith(text) && text.length >= 3) return addDays(from, 1)
  if (text === 'yesterday') return addDays(from, -1)

  const relative = /^(?:in )?(\d{1,4}) ?(d|days?|w|weeks?)$/.exec(text)
  if (relative) return addDays(from, +relative[1] * (relative[2].startsWith('w') ? 7 : 1))
  if (text === 'next week') return addDays(from, 7)

  // A weekday is always the coming one, never today.
  const day = find(DAYS, text.replace(/^(next|on) /, ''))
  if (day >= 0) return addDays(from, (day - weekday(from) + 7) % 7 || 7)

  const named = /^([a-z]+)\.? (\d{1,2})(?:st|nd|rd|th)?(?: (\d{4}))?$/.exec(text)
  const reversed = /^(\d{1,2})(?:st|nd|rd|th)? ([a-z]+)\.?(?: (\d{4}))?$/.exec(text)
  const [monthWord, dayText, yearText] = named ? [named[1], named[2], named[3]] : reversed ? [reversed[2], reversed[1], reversed[3]] : []
  if (!monthWord) return null
  const month = find(MONTHS, monthWord) + 1
  if (!month) return null
  if (yearText) return make(+yearText, month, +dayText!)
  // Without a year, take the next time that day comes round.
  const year = +from.slice(0, 4)
  for (let y = year; y <= year + 8; y++) {
    const date = make(y, month, +dayText!)
    if (date && date >= from) return date
  }
  return null
}

export function formatDate(date: string, from = today()): string {
  if (date === from) return 'Today'
  if (date === addDays(from, 1)) return 'Tomorrow'
  if (date === addDays(from, -1)) return 'Yesterday'
  const month = MONTHS[+date.slice(5, 7) - 1]
  const label = `${month[0].toUpperCase()}${month.slice(1, 3)} ${+date.slice(8)}`
  return date.slice(0, 4) === from.slice(0, 4) ? label : `${label}, ${date.slice(0, 4)}`
}

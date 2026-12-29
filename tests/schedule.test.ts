import { expect, it } from 'vitest'
import { Graph } from '../shared/graph'
import type { Item, Link } from '../shared/items'
import { dateOf, inOrder, Schedule } from '../src/timeline/schedule'

const NOW = '2027-03-10'
const item = (id: string, set: Partial<Item> = {}): Item => ({
  id, type: 'task', title: id, body: '', status: 'todo', start_date: null, due_date: null, project_id: 'p', x: null, y: null, archived: false, milestone: false,
  created_at: `2027-01-01T00:00:${id.charCodeAt(0) % 60}`, updated_at: '', completed_at: null, deleted_at: null, rev: 1, body_rev: 1, seq: 1, ...set,
} as Item)
const project = (id: string, set: Partial<Item> = {}) => item(id, { type: 'project', project_id: null, ...set })

function plan(list: Item[], links = '') {
  const items = new Map([project('p'), ...list].map((i) => [i.id, i]))
  const all = links.split(' ').filter(Boolean).map((text, i): Link => ({ id: `l${i}`, from_id: text.split('>')[0], to_id: text.split('>')[1], kind: 'then', created_at: '', deleted_at: null, seq: 0 }))
  const graph = new Graph(items, all, new Map())
  const schedule = new Schedule(items, graph, NOW)
  /** Written as "03-10..03-12", with ~ for estimates and ! for the day it really runs to. */
  const show = (id: string) => {
    const span = schedule.span(id)
    const day = (n: number) => dateOf(n).slice(5)
    return span && `${span.guessStart ? '~' : ''}${day(span.start)}..${span.guessEnd ? '~' : ''}${day(span.end)}${span.late === null ? '' : `!${day(span.late)}`}`
  }
  return { show, order: () => inOrder([...items.values()].filter((i) => i.type === 'task'), graph, schedule).map((i) => i.id).join(' ') }
}

it('uses the dates you set as they are', () => {
  const { show } = plan([
    item('a', { start_date: '2027-03-20', due_date: '2027-03-25' }),
    item('b', { start_date: '2027-03-01', due_date: '2027-03-05' }),
    item('c', { start_date: '2027-03-01' }),
    item('d', { start_date: '2027-04-01' }),
    item('e', { due_date: '2027-03-15' }),
    item('f', { due_date: '2027-03-05' }),
    item('g'),
  ])
  expect(show('a')).toBe('03-20..03-25')
  expect(show('b')).toBe('03-01..03-05!03-10')
  expect(show('c')).toBe('03-01..~03-10')
  expect(show('d')).toBe('04-01..~04-01')
  expect(show('e')).toBe('~03-10..03-15')
  expect(show('f')).toBe('~03-05..03-05!03-10')
  expect(show('g')).toBe('~03-10..~03-10')
})

it('starts work after what comes before it', () => {
  const { show } = plan([
    item('a', { due_date: '2027-03-15' }), item('b', { due_date: '2027-03-20' }), item('c'), item('d'),
    item('late', { due_date: '2027-03-01' }), item('e'), item('tight', { due_date: '2027-03-12' }),
  ], 'a>b b>c c>d late>e a>tight')
  expect(show('b')).toBe('~03-16..03-20')
  expect(show('c')).toBe('~03-21..~03-21')
  expect(show('d')).toBe('~03-22..~03-22')
  expect(show('e')).toBe('~03-11..~03-11')
  expect(show('tight')).toBe('~03-12..03-12')
})

it('shows finished work when it happened, and passes over skipped work', () => {
  const noon = (day: string) => new Date(`${day}T12:00:00`).toISOString()
  const { show } = plan([
    item('a', { status: 'done', completed_at: noon('2027-03-04'), start_date: '2027-03-02', due_date: '2027-03-30' }),
    item('b', { status: 'done', completed_at: noon('2027-03-05') }),
    item('early', { status: 'done', completed_at: noon('2027-03-05'), start_date: '2027-04-01' }),
    item('open', { due_date: '2027-03-18' }), item('s', { status: 'skipped' }), item('after'),
  ], 'open>s s>after')
  expect(show('a')).toBe('03-02..03-04')
  expect(show('b')).toBe('~03-05..03-05')
  expect(show('early')).toBe('03-05..03-05')
  expect(show('s')).toBeNull()
  expect(show('after')).toBe('~03-19..~03-19')
})

it('gives projects the length of their tasks, unless they have dates', () => {
  const inside = (id: string, project_id: string, set: Partial<Item> = {}) => item(id, { project_id, ...set })
  const { show } = plan([
    item('a', { start_date: '2027-03-12', due_date: '2027-03-20' }),
    project('q'), inside('x', 'q'), inside('y', 'q'),
    project('r', { start_date: '2027-05-01', due_date: '2027-05-10' }), inside('z', 'r'), inside('w', 'r', { due_date: '2027-05-20' }),
    project('empty', { due_date: '2027-03-15' }),
  ], 'p>q x>y')
  expect(show('p')).toBe('~03-12..~03-20')
  // Everything in a project waits for the project before it.
  expect(show('x')).toBe('~03-21..~03-21')
  expect(show('q')).toBe('~03-21..~03-22')
  expect(show('z')).toBe('~05-01..~05-01')
  expect(show('r')).toBe('05-01..05-10!05-20')
  expect(show('empty')).toBe('~03-10..03-15')
})

it('lists work in the order it is done, whatever the dates say', () => {
  expect(plan([item('c'), item('a'), item('b')], 'a>b b>c').order()).toBe('a b c')
  expect(plan([item('a', { due_date: '2027-03-30', start_date: '2027-03-29' }), item('b', { start_date: '2027-03-11' }), item('c', { start_date: '2027-03-12' })], 'a>b').order()).toBe('c a b')
  // Two devices can make a loop for a moment.
  const loop = plan([item('a'), item('b')], 'a>b b>a')
  expect(loop.order().length).toBe(3)
  expect(loop.show('a')).toBeTruthy()
})

it('handles thousands of tasks in one chain', () => {
  const list = Array.from({ length: 3000 }, (_, i) => item(`t${i}`, { status: i % 2 ? 'skipped' : 'todo' }))
  const { show, order } = plan(list, list.slice(1).map((_, i) => `t${i}>t${i + 1}`).join(' '))
  expect(show('t2998')).toBeTruthy()
  expect(order().split(' ').filter((id) => id !== 'p').length).toBe(3000)
})

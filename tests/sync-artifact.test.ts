import { describe, expect, it } from 'vitest'
import { type Fields, merge } from '../.claude/skills/sync-artifact/scripts/merge'

const task = (extra: Partial<Fields> = {}): Fields => ({ title: 'A', status: 'To do', due: '', after: '', start: '', milestone: '', notes: '', ...extra })

describe('syncing a tracker with a project', () => {
  it('takes a change from whichever side made it', () => {
    const { rows, questions } = merge({ base: { T1: task() }, sheet: { T1: task({ due: '2027-01-02' }) }, dianote: { T1: task({ status: 'Done' }) } })
    expect(rows.T1).toEqual(task({ due: '2027-01-02', status: 'Done' }))
    expect(questions).toEqual([])
  })

  it('asks when both changed the same field, and only about that field', () => {
    const input = { base: { T1: task() }, sheet: { T1: task({ title: 'B', notes: 'x' }) }, dianote: { T1: task({ title: 'C' }) } }
    const asked = merge(input)
    expect(asked.questions).toEqual([{ key: 'T1.title', title: 'C', sheet: 'B', dianote: 'C' }])
    expect(asked.rows.T1).not.toHaveProperty('title')
    expect(asked.rows.T1.notes).toBe('x')
    expect(asked.base.T1.title).toBe('A')
    expect(merge({ ...input, decisions: { 'T1.title': 'sheet' } }).rows.T1.title).toBe('B')
    expect(merge({ ...input, decisions: { '*': 'dianote' } }).rows.T1.title).toBe('C')
    expect(merge({ ...input, decisions: { 'T1.title': { value: 'B and C' } } }).rows.T1.title).toBe('B and C')
  })

  it('does not ask when both made the same change', () => {
    const { questions, base } = merge({ base: { T1: task() }, sheet: { T1: task({ title: 'B' }) }, dianote: { T1: task({ title: 'B' }) } })
    expect(questions).toEqual([])
    expect(base.T1.title).toBe('B')
  })

  it('adds what is new on one side', () => {
    const { rows, questions } = merge({ base: {}, sheet: { T1: task() }, dianote: { T2: task({ title: 'B' }) } })
    expect(rows).toEqual({ T1: task(), T2: task({ title: 'B' }) })
    expect(questions).toEqual([])
  })

  for (const [gone, other] of [['sheet', 'dianote'], ['dianote', 'sheet']] as const) {
    it(`never deletes by itself what is gone from ${gone}`, () => {
      const input = { base: { T1: task(), T2: task({ after: 'T1' }) }, sheet: { T2: task({ after: 'T1' }) }, dianote: { T2: task({ after: 'T1' }) }, [other]: { T1: task(), T2: task({ after: 'T1' }) } }
      const asked = merge(input)
      expect(asked.questions).toEqual([{ key: 'T1', title: 'A', goneFrom: gone }])
      expect(asked.remove).toEqual({ sheet: [], dianote: [] })
      // "*" is for fields. It never decides about a whole task.
      expect(merge({ ...input, decisions: { '*': gone } }).questions).toHaveLength(1)

      const deleted = merge({ ...input, decisions: { T1: 'delete' } })
      expect(deleted.remove[other]).toEqual(['T1'])
      expect(deleted.rows.T2.after).toBe('')

      const restored = merge({ ...input, decisions: { T1: 'restore' } })
      expect(restored.rows.T1).toEqual(task())
      expect(restored.rows.T2.after).toBe('T1')
    })
  }

  it('leaves out what is wrong, and forgets what is gone from both', () => {
    const { rows, questions, base } = merge({ base: { T1: task(), T2: task() }, sheet: { T1: task({ due: 'someday' }) }, dianote: { T1: task({ due: '2027-01-01' }) }, skip: new Set(['T1.due']) })
    expect(rows.T1).not.toHaveProperty('due')
    expect(questions).toEqual([])
    expect(base).toEqual({ T1: task() })
  })
})

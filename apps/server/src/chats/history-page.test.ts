import { expect, it, vi } from 'vitest'
import { historyPageQuery, normalizeSiblingInput, selectHistoryPage } from './history-page.js'
const rows = Array.from({ length: 1200 }, (_, i) => ({ id: String(i), parentResponseId: i ? String(i - 1) : null, input: [] }))
it('pages backward on the selected lineage without skipping or repeating turns', () => {
  const newest = selectHistoryPage(rows, '1199', 500)
  expect(newest.turns).toEqual(rows.slice(700))
  expect(newest.history).toEqual({ offset: 700, hasMore: true, before: '700', leafId: '1199' })
  const older = selectHistoryPage(rows, '1199', 500, newest.history.before!)
  expect(older.turns).toEqual(rows.slice(200, 700))
  const oldest = selectHistoryPage(rows, '1199', 500, older.history.before!)
  expect(oldest.turns).toEqual(rows.slice(0, 200))
  expect(oldest.history.hasMore).toBe(false)
})
it('rejects a cursor on an abandoned branch and bounds page sizes', () => {
  expect(() => selectHistoryPage(rows, '20', 500, '100')).toThrow('branch changed')
  expect(historyPageQuery.safeParse({ historyLimit: 1001 }).success).toBe(false)
  expect(historyPageQuery.safeParse({ historyLimit: 0 }).success).toBe(false)
  expect(historyPageQuery.safeParse({ historyLimit: 500, before: 'bad' }).success).toBe(false)
})
it('skips JSON.parse when userMessageId is present and parses legacy string input when null', () => {
  const parseSpy = vi.spyOn(JSON, 'parse')
  try {
    expect(normalizeSiblingInput('msg-1', null)).toEqual([])
    expect(normalizeSiblingInput('msg-1', '[]')).toEqual([])
    expect(parseSpy).not.toHaveBeenCalled()
    expect(normalizeSiblingInput(null, '[{"role":"user","content":"hi"}]')).toEqual([{ role: 'user', content: 'hi' }])
    expect(parseSpy).toHaveBeenCalledTimes(1)
  } finally {
    parseSpy.mockRestore()
  }
})
it('handles null leaf fallback, missing/deleted leaf, and cyclic parent graphs safely', () => {
  expect(selectHistoryPage(rows.slice(0, 3), null, 10).turns.map(r => r.id)).toEqual(['0', '1', '2'])
  expect(selectHistoryPage(rows.slice(0, 3), 'deleted-leaf', 10)).toEqual({
    turns: [],
    history: { offset: 0, hasMore: false, before: null, leafId: null },
  })
  const cyclic = [
    { id: 'a', parentResponseId: 'b', input: [] },
    { id: 'b', parentResponseId: 'a', input: [] },
  ]
  expect(selectHistoryPage(cyclic, 'a', 10).turns.map(r => r.id)).toEqual(['b', 'a'])
})

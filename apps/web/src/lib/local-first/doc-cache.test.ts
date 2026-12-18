import { describe, expect, it } from 'vitest'
import { docCacheName } from './doc-cache'

describe('document cache names', () => {
  it('keeps Markdown copies where they were before document kinds', () => {
    expect(docCacheName('account', 'doc-1')).toBe('pulpo-doc:account:doc-1')
    expect(docCacheName('account', 'doc-1', 'markdown')).toBe('pulpo-doc:account:doc-1')
  })

  it('keeps each other kind apart, under the account prefix that sign-out clears', () => {
    const names = (['document', 'spreadsheet', 'presentation'] as const).map((kind) => docCacheName('account', 'doc-1', kind))
    expect(names).toEqual(['pulpo-doc:account:document:doc-1', 'pulpo-doc:account:spreadsheet:doc-1', 'pulpo-doc:account:presentation:doc-1'])
    for (const name of names) expect(name.startsWith('pulpo-doc:account:')).toBe(true)
  })
})

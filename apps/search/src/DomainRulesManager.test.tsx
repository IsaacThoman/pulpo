// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { SearchDomainRule } from '@pulpo/contracts/search'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DomainRulesManager } from './DomainRulesManager'

type Rules = Record<string, SearchDomainRule>
function Manager({ initial, onChange }: { initial?: Rules; onChange?: (rules: Rules) => void }) {
  const [domains, setDomains] = useState(() => initial ?? {})
  return <DomainRulesManager domains={domains} onChange={next => { setDomains(next); onChange?.(next) }} />
}

function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
}

function click(name: string) {
  fireEvent.click(screen.getByRole('button', { name }))
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('DomainRulesManager', () => {
  it('adds, searches, filters, changes tiers and removes rules, including legacy hidden domains', () => {
    const onChange = vi.fn()
    render(<Manager initial={{ 'spam.com': 'hide', 'mdn.io': 'boost', 'docs.rs': 'pin', 'lower.com': 'lower' }} onChange={onChange} />)
    const tiers = [['Pinned', 'docs.rs'], ['Boosted', 'mdn.io'], ['Lowered', 'lower.com'], ['Blocked', 'spam.com']]
    for (const [label, domain] of tiers) {
      click(label)
      expect(screen.getByText(domain!)).toBeDefined()
      expect(screen.getAllByRole('listitem')).toHaveLength(1)
    }
    click('All')
    fill('Find a domain', 'MDN')
    expect(screen.getByText('mdn.io')).toBeDefined()
    expect(screen.queryByText('docs.rs')).toBeNull()
    fill('Rule for mdn.io', 'lower')
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ 'mdn.io': 'lower' }))
    click('Remove rule for mdn.io')
    expect(onChange.mock.lastCall?.[0]).not.toHaveProperty('mdn.io')
    fill('Find a domain', '')
    fill('Domain', 'BÜCHER.de.')
    fill('New rule tier', 'pin')
    click('Add rule')
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ 'xn--bcher-kva.de': 'pin' }))
    expect(screen.getByText('xn--bcher-kva.de')).toBeDefined()
  })

  it('merges Kagi tiers, plain domains and uBlacklist patterns and formats both export types', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    const onChange = vi.fn()
    render(<Manager initial={{ 'original.com': 'hide', 'docs.rs': 'lower' }} onChange={onChange} />)
    fireEvent.click(screen.getByText('Import domain rules'))
    fill('Rules to import', [
      '# Comment', '*://*.example.com/*', 'pin:docs.rs', 'boost:mdn.io', 'lower:low.com',
      'block:spam.com', 'plain.com', '*://example.com/path/*', '@*://*.allowed.com/*',
    ].join('\n'))
    click('Import rules')
    expect(onChange).toHaveBeenCalledWith({
      'docs.rs': 'pin', 'example.com': 'block', 'low.com': 'lower', 'mdn.io': 'boost',
      'original.com': 'hide', 'plain.com': 'block', 'spam.com': 'block',
    })
    expect(screen.getByRole('status').textContent).toBe('Imported 6 rules. Skipped 2 unsupported lines.')
    fireEvent.click(screen.getByText('Export domain rules'))
    const exported = screen.getByLabelText('Exported rules') as HTMLTextAreaElement
    expect(exported.value.split('\n')).toEqual([
      'pin:docs.rs', 'block:example.com', 'lower:low.com', 'boost:mdn.io', 'block:original.com', 'block:plain.com', 'block:spam.com',
    ])
    fill('Export format', 'ublacklist')
    expect(exported.value.split('\n')).toEqual([
      '*://*.example.com/*', '*://*.original.com/*', '*://*.plain.com/*', '*://*.spam.com/*',
    ])
    click('Copy rules')
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Domain rules copied.'))
    expect(writeText).toHaveBeenCalledWith(exported.value)
  })

  it('rejects invalid domains and imports that exceed 1,000 rules', () => {
    const initial: Rules = Object.fromEntries(Array.from({ length: 999 }, (_, index) => [`site${index}.com`, 'pin']))
    const onChange = vi.fn()
    render(<Manager initial={initial} onChange={onChange} />)
    click('Blocked')
    fill('Domain', 'https://some-site.com/path')
    click('Add rule')
    expect(screen.getByRole('alert').textContent).toMatch(/Enter a domain/)
    fireEvent.click(screen.getByText('Import domain rules'))
    fill('Rules to import', 'one.com\ntwo.com')
    click('Import rules')
    expect(screen.getByRole('alert').textContent).toBe('Save up to 1,000 domain rules.')
    expect(onChange).not.toHaveBeenCalled()
    fill('Rules to import', 'one.com')
    click('Import rules')
    expect(Object.keys(onChange.mock.lastCall?.[0])).toHaveLength(1_000)
    fill('Rule for one.com', 'boost')
    expect(onChange.mock.lastCall?.[0]['one.com']).toBe('boost')
  })
})

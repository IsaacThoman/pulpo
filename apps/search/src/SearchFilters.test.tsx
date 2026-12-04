// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { searchLanguages, searchRegions } from '@pulpo/contracts/search'
import type { ComponentProps } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SearchFilters } from './SearchFilters'

type Props = ComponentProps<typeof SearchFilters>
const base = {
  dates: ['day', 'week'], allowCustomDates: true, allowRegion: true, defaultRegion: 'gb', defaultSafeSearch: true,
  date: '', region: '', dateRange: undefined, safeSearch: undefined,
} satisfies Omit<Props, 'onApply'>
const provider = () => ({
  choices: ['kagi', 'brave', 'exa', 'firecrawl'] as const,
  selected: undefined, used: 'kagi' as const, onChange: vi.fn(),
})

function openFilters() {
  fireEvent.click(screen.getByText('Filters'))
}

afterEach(cleanup)

describe('SearchFilters', () => {
  it('preserves the legacy provider callback and exact filter payload', () => {
    const onApply = vi.fn()
    const searchProvider = provider()
    render(<SearchFilters {...base} onApply={onApply} searchProvider={{ ...searchProvider, choices: [...searchProvider.choices] }} />)
    openFilters()
    fireEvent.change(screen.getByLabelText('Search provider'), { target: { value: 'brave' } })
    expect(searchProvider.onChange).toHaveBeenCalledWith('brave')
    expect(onApply).not.toHaveBeenCalled()
    openFilters()
    expect(screen.queryByLabelText('Language')).toBeNull()
    expect(screen.queryByRole('switch', { name: 'Verbatim' })).toBeNull()
    fireEvent.change(screen.getByLabelText('Region'), { target: { value: 'any' } })
    fireEvent.change(screen.getByLabelText('SafeSearch'), { target: { value: 'off' } })
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))
    expect(onApply).toHaveBeenCalledWith({ date: '', dateRange: undefined, region: '', regionOverride: true, safeSearch: false })
  })

  it('renders every contract region and language, and applies distinct language preferences', () => {
    const onApply = vi.fn()
    render(<SearchFilters {...base} onApply={onApply} allowLanguage defaultLanguage="en" />)
    openFilters()
    const regions = (screen.getByLabelText('Region') as HTMLSelectElement).options
    const languages = (screen.getByLabelText('Language') as HTMLSelectElement).options
    expect(Array.from(regions).map(option => option.value)).toEqual(['', 'any', ...searchRegions.slice(1).map(([code]) => code)])
    expect(Array.from(languages).map(option => option.value)).toEqual(['default', ...searchLanguages.map(([code]) => code)])
    expect(languages[0]?.text).toBe('Default (English)')
    fireEvent.change(screen.getByLabelText('Region'), { target: { value: 'za' } })
    fireEvent.change(screen.getByLabelText('Language'), { target: { value: 'sw' } })
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))
    expect(onApply).toHaveBeenLastCalledWith(expect.objectContaining({ region: 'za', language: 'sw' }))
    openFilters()
    fireEvent.change(screen.getByLabelText('Language'), { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))
    expect(onApply).toHaveBeenLastCalledWith(expect.objectContaining({ language: '' }))
  })

  it('applies verbatim with blended mode and can switch to a configured engine', () => {
    const onApply = vi.fn()
    const searchProvider = provider()
    const props = { ...base, onApply, searchProvider: { ...searchProvider, choices: [...searchProvider.choices] } }
    const { rerender } = render(<SearchFilters {...props} verbatim={false} searchMode="auto" />)
    openFilters()
    const mode = screen.getByLabelText('Search mode')
    expect(Array.from((mode as HTMLSelectElement).options).map(option => option.text))
      .toEqual(['Default', 'Best (Blended)', 'Kagi', 'Brave', 'Exa', 'Firecrawl'])
    fireEvent.change(mode, { target: { value: 'blended' } })
    fireEvent.click(screen.getByRole('switch', { name: 'Verbatim' }))
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))
    expect(onApply).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'blended', provider: undefined, verbatim: true }))
    rerender(<SearchFilters {...props} verbatim searchMode="blended" />)
    fireEvent.click(screen.getByText('Verbatim · Best (Blended)'))
    fireEvent.change(screen.getByLabelText('Search mode'), { target: { value: 'exa' } })
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))
    expect(onApply).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'single', provider: 'exa', verbatim: true }))
    expect(searchProvider.onChange).not.toHaveBeenCalled()
  })

  it('resets new filters and still validates custom date ranges', () => {
    const onApply = vi.fn()
    render(<SearchFilters {...base} onApply={onApply} allowLanguage language="en" verbatim searchMode="blended" />)
    fireEvent.click(screen.getByText('English · Verbatim · Best (Blended)'))
    fireEvent.change(screen.getByLabelText('Date range'), { target: { value: 'custom' } })
    fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2026-02-01' } })
    fireEvent.change(screen.getByLabelText('End date'), { target: { value: '2026-01-01' } })
    expect((screen.getByRole('button', { name: 'Apply' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Reset' }))
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))
    expect(onApply).toHaveBeenLastCalledWith(expect.objectContaining({
      date: '', dateRange: undefined, language: undefined, verbatim: false, mode: 'auto', provider: undefined,
    }))
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    expect(onApply.mock.calls[1]).toEqual(onApply.mock.calls[0])
  })
})

// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { SearchCustomLens } from '@pulpo/contracts/search'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LensEditor } from './LensEditor'

const lens: SearchCustomLens = {
  id: 'manuals', name: 'Manuals', description: 'Developer sites', includeDomains: ['docs.rs'],
  excludeDomains: ['example.com'], keywords: ['reference guide'], date: 'week', region: 'jp', smallWebBoost: true,
}

function Editor({ initial, onChange }: {
  initial?: SearchCustomLens[]
  onChange?: (lenses: SearchCustomLens[]) => void
}) {
  const [lenses, setLenses] = useState(() => initial ?? [])
  return <LensEditor lenses={lenses} onChange={next => { setLenses(next); onChange?.(next) }} />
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

describe('LensEditor', () => {
  it('lists all eight built-in lenses and saves, edits, and deletes custom lenses', () => {
    const onChange = vi.fn()
    render(<Editor onChange={onChange} />)
    fireEvent.click(screen.getByText('Built-in lenses'))
    for (const name of ['All Web', 'Developer & Docs', 'Discussions & Forums', 'Academic & Papers', 'Small Web', 'Human Reviews', 'Quality News', 'PDFs & Books']) {
      expect(screen.getByText(name)).toBeDefined()
    }
    click('Create lens')
    fill('Name', 'Manuals')
    fill('Description', 'Developer sites')
    fill('Included domains', 'DOCS.rs, BüCHER.de\ndocs.rs.')
    fill('Excluded domains', 'example.com')
    fill('Extra keywords', 'reference guide, Rust')
    fill('Default date filter', 'week')
    fill('Default region', 'jp')
    fireEvent.click(screen.getByRole('switch', { name: 'Small Web boost' }))
    click('Save lens')
    const [created] = onChange.mock.calls[0]![0] as SearchCustomLens[]
    expect(created).toMatchObject({
      ...lens, id: expect.any(String), includeDomains: ['docs.rs', 'xn--bcher-kva.de'], keywords: ['reference guide', 'Rust'],
    })
    click('Edit Manuals')
    expect((screen.getByLabelText('Included domains') as HTMLTextAreaElement).value).toBe('docs.rs\nxn--bcher-kva.de')
    fill('Name', 'Rust docs')
    fill('Default date filter', '')
    click('Save lens')
    expect(onChange).toHaveBeenLastCalledWith([expect.objectContaining({ id: created?.id, name: 'Rust docs', date: undefined })])
    click('Delete Rust docs')
    expect(onChange).toHaveBeenLastCalledWith([])
  })

  it('shares JSON and accepts both pasted JSON and a UTF-8 base64url fragment', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    const onChange = vi.fn()
    render(<Editor initial={[lens]} onChange={onChange} />)
    click('Share Manuals')
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Lens copied.'))
    const json = (screen.getByLabelText('Shareable lens JSON') as HTMLTextAreaElement).value
    expect(writeText).toHaveBeenCalledWith(json)
    expect(JSON.parse(json)).toEqual(lens)
    fireEvent.click(screen.getByText('Import a lens'))
    fill('Lens JSON or token', json)
    click('Import lens')
    expect(onChange).toHaveBeenLastCalledWith([lens, { ...lens, id: expect.not.stringMatching(/^manuals$/) }])
    const token = Buffer.from(JSON.stringify({ ...lens, name: 'Bibliothèque' })).toString('base64url')
    fill('Lens JSON or token', 'https://search.pulpo.baby/#lens=' + token)
    click('Import lens')
    expect(onChange.mock.calls[1]![0][2]).toMatchObject({ name: 'Bibliothèque', includeDomains: ['docs.rs'] })
  })

  it('rejects invalid domains and malformed imports without replacing lenses', () => {
    const onChange = vi.fn()
    render(<Editor onChange={onChange} />)
    click('Create lens')
    fill('Name', 'Manuals')
    fill('Included domains', 'https://docs.rs/path')
    click('Save lens')
    expect(screen.getByRole('alert').textContent).toMatch(/valid included domains/)
    click('Cancel')
    fireEvent.click(screen.getByText('Import a lens'))
    fill('Lens JSON or token', 'malformed input')
    click('Import lens')
    expect(screen.getByRole('alert').textContent).toMatch(/JSON or a shared lens token/)
    fill('Lens JSON or token', JSON.stringify({ ...lens, date: 'yesterday' }))
    click('Import lens')
    expect(screen.getByRole('alert').textContent).toMatch(/valid date filter/)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('allows editing an existing lens at the 25-lens limit', () => {
    const initial = Array.from({ length: 25 }, (_, index) => ({ ...lens, id: 'manuals-' + index, name: 'Manual ' + index }))
    render(<Editor initial={initial} />)
    expect((screen.getByRole('button', { name: 'Create lens' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByText('Import a lens'))
    expect((screen.getByRole('button', { name: 'Import lens' }) as HTMLButtonElement).disabled).toBe(true)
    click('Edit Manual 0')
    fill('Name', 'Edited manual')
    click('Save lens')
    expect(screen.getByText('Edited manual')).toBeDefined()
  })
})

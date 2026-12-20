// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PresetIcon } from './PresetIcon'
import { resetPresetIconBundleForTests, toLucideExportName } from './preset-icon-options'

function StubCamera({ className }: { className?: string }) {
  return <svg className={className}><path data-testid="camera" d="M1 2L3 4" /></svg>
}

function StubTally1({ className }: { className?: string }) {
  return <svg className={className}><path data-testid="tally-1" d="M5 6L7 8" /></svg>
}

function StubAArrowDown({ className }: { className?: string }) {
  return <svg className={className}><path data-testid="a-arrow-down" d="M9 10L11 12" /></svg>
}

afterEach(() => {
  cleanup()
  resetPresetIconBundleForTests()
})

describe('PresetIcon rendering', () => {
  it('renders static default and popular icons synchronously without loading the full bundle', () => {
    const loader = vi.fn(async () => ({}))
    resetPresetIconBundleForTests(loader)

    for (const name of ['circle', 'shield', 'shield-check', 'shield-alert', 'brain', 'chart-no-axes-column', 'wand-sparkles']) {
      const markup = renderToStaticMarkup(<PresetIcon name={name} className="opacity-70" />)
      expect(markup).toContain('<svg')
      expect(markup).toContain('opacity-70')
    }
    expect(loader).not.toHaveBeenCalled()
  })

  it('converts kebab-case icon names with digits and single-letter prefixes to PascalCase', () => {
    expect(toLucideExportName('chart-no-axes-column')).toBe('ChartNoAxesColumn')
    expect(toLucideExportName('tally-1')).toBe('Tally1')
    expect(toLucideExportName('a-arrow-down')).toBe('AArrowDown')
  })

  it('shares pending bundle loads and renders cached custom icons immediately after remounting', async () => {
    let resolve!: (value: Record<string, unknown>) => void
    const loader = vi.fn(() => new Promise<Record<string, unknown>>((done) => { resolve = done }))
    resetPresetIconBundleForTests(loader)

    const first = render(<><PresetIcon name="camera" /><PresetIcon name="tally-1" /><PresetIcon name="a-arrow-down" /></>)
    expect(first.container.querySelectorAll('circle')).toHaveLength(3)
    await vi.waitFor(() => expect(loader).toHaveBeenCalledTimes(1))

    await act(async () => {
      resolve({ Camera: StubCamera, Tally1: StubTally1, AArrowDown: StubAArrowDown })
    })
    expect(first.getByTestId('camera')).toBeTruthy()
    expect(first.getByTestId('tally-1')).toBeTruthy()
    expect(first.getByTestId('a-arrow-down')).toBeTruthy()
    first.unmount()

    // No effects or async work can run during this render.
    expect(renderToStaticMarkup(<PresetIcon name="camera" />)).toContain('data-testid="camera"')
    const remounted = render(<PresetIcon name="camera" className="opacity-70" />)
    expect(remounted.getByTestId('camera')).toBeTruthy()
    expect(remounted.container.querySelector('circle')).toBeNull()
    expect(remounted.container.querySelector('svg')?.classList.contains('opacity-70')).toBe(true)
    expect(loader).toHaveBeenCalledTimes(1)
  })

  it('does not display a previous icon when the name changes during loading', async () => {
    let resolve!: (value: Record<string, unknown>) => void
    const loader = vi.fn(() => new Promise<Record<string, unknown>>((done) => { resolve = done }))
    resetPresetIconBundleForTests(loader)

    const view = render(<PresetIcon name="camera" />)
    view.rerender(<PresetIcon name="not-an-icon" />)
    await act(async () => { resolve({ Camera: StubCamera }) })
    expect(view.queryByTestId('camera')).toBeNull()
    expect(view.container.querySelector('circle')).toBeTruthy()

    view.rerender(<PresetIcon name="camera" />)
    expect(view.getByTestId('camera')).toBeTruthy()
    expect(view.container.querySelector('circle')).toBeNull()
  })

  it('keeps the fallback on failure and retries on a later mount', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const loader = vi.fn<() => Promise<Record<string, unknown>>>()
    resetPresetIconBundleForTests(loader)

    try {
      loader.mockRejectedValueOnce(new Error('Chunk unavailable'))
      const first = render(<PresetIcon name="camera" />)
      await act(async () => {})
      expect(first.container.querySelector('circle')).toBeTruthy()
      expect(error).toHaveBeenCalledTimes(1)
      first.unmount()

      loader.mockResolvedValueOnce({ default: { Camera: StubCamera } })
      const retried = render(<PresetIcon name="camera" />)
      await act(async () => {})
      expect(retried.getByTestId('camera')).toBeTruthy()
      expect(retried.container.querySelector('circle')).toBeNull()
      expect(loader).toHaveBeenCalledTimes(2)
    } finally {
      error.mockRestore()
    }
  })

  it('loads arbitrary Lucide icons from the real CommonJS bundle', async () => {
    resetPresetIconBundleForTests()
    const view = render(<PresetIcon name="tally-1" />)
    await vi.waitFor(() => {
      expect(view.container.querySelector('circle')).toBeNull()
      expect(view.container.querySelector('svg')).toBeTruthy()
    })
  })
})

// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PackageCard, type DeveloperPackage } from './PackageCard'

const writeText = vi.fn<(command: string) => Promise<void>>()
const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')

beforeEach(() => {
  writeText.mockReset()
  writeText.mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
})
afterEach(() => {
  cleanup()
  if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard)
  else Reflect.deleteProperty(navigator, 'clipboard')
})

describe('developer package card', () => {
  it.each([
    ['npm', '@types/node', 'npm i @types/node', 'https://www.npmjs.com/package/@types/node', 'Registry'],
    ['pypi', 'httpx', 'pip install httpx', 'https://pypi.org/project/httpx/', 'Registry'],
    ['crates', 'serde', 'cargo add serde', 'https://crates.io/crates/serde', 'Registry'],
    ['github', 'astral-sh/ruff', 'git clone https://github.com/astral-sh/ruff.git', 'https://github.com/astral-sh/ruff', 'Repo'],
  ] as const)('renders the %s link and copies the generated command', async (registry, name, command, href, label) => {
    render(<PackageCard packageInfo={{ registry, name }} newTab />)
    expect(screen.getByRole('heading', { name })).toBeDefined()
    expect(screen.getByText(command)).toBeDefined()
    expect(screen.getByRole('link', { name: label }).getAttribute('href')).toBe(href)
    expect(screen.getByRole('link', { name: label }).getAttribute('target')).toBe('_blank')
    fireEvent.click(screen.getByRole('button', { name: 'Copy command' }))
    expect(writeText).toHaveBeenCalledExactlyOnceWith(command)
    expect((await screen.findByRole('status')).textContent).toBe('Copied')
  })

  it('shows version, license, popularity, description and supplied project links', () => {
    const packageInfo: DeveloperPackage = {
      registry: 'npm', name: 'zod', version: '4.0.0', license: 'MIT', weeklyDownloads: 3000,
      stars: 240, description: 'Schema validation.', repoUrl: 'https://github.com/colinhacks/zod',
      homepageUrl: 'https://zod.dev/', registryUrl: 'https://www.npmjs.com/package/zod',
    }
    render(<PackageCard packageInfo={packageInfo} />)
    expect(screen.getByText('npm')).toBeDefined()
    expect(screen.getByText(/Version 4.0.0 · Licensed MIT · .* weekly downloads · 240 stars/)).toBeDefined()
    expect(screen.getByText('Schema validation.')).toBeDefined()
    expect(screen.getByRole('link', { name: 'Registry' }).getAttribute('href')).toBe(packageInfo.registryUrl)
    expect(screen.getByRole('link', { name: 'Repo' }).getAttribute('href')).toBe(packageInfo.repoUrl)
    expect(screen.getByRole('link', { name: 'Homepage' }).getAttribute('href')).toBe(packageInfo.homepageUrl)
  })

  it('omits unsafe links and never makes shell syntax part of an install command', () => {
    render(<PackageCard packageInfo={{ registry: 'npm', name: 'zod; echo surprise', homepageUrl: 'javascript:alert(1)' }} />)
    expect(screen.queryByRole('link')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Copy command' })).toBeNull()
  })

  it('reports clipboard failure and leaves the command selectable', async () => {
    writeText.mockRejectedValue(new Error('denied'))
    render(<PackageCard packageInfo={{ registry: 'npm', name: 'zod' }} />)
    fireEvent.click(screen.getByRole('button', { name: 'Copy command' }))
    expect((await screen.findByRole('status')).textContent).toContain('Couldn’t copy.')
    expect(screen.getByText('npm i zod')).toBeDefined()
  })
})

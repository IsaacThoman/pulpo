import { describe, expect, it, vi } from 'vitest'
import type { PackageTarget } from '../planner.js'
import { createDevCardResolver } from './dev-cards.js'

describe('developer package cards', () => {
  const fixtures = [
    { target: { registry: 'npm', name: '@scope/tool' }, url: 'https://registry.npmjs.org/%40scope%2Ftool',
      row: { name: '@scope/tool', 'dist-tags': { latest: '1.2.3' }, repository: { url: 'git+https://github.com/scope/tool' } },
      expected: { version: '1.2.3', installCommand: 'npm install @scope/tool', downloads: 86, repoUrl: 'https://github.com/scope/tool' } },
    { target: { registry: 'pypi', name: 'tool' }, url: 'https://pypi.org/pypi/tool/json',
      row: { info: { name: 'tool', version: '1.2.3', license_expression: 'MIT', project_urls: { Source: 'https://github.com/user/tool' } },
        urls: [{ upload_time_iso_8601: '2025-02-01' }, { upload_time_iso_8601: '2025-01-01' }] },
      expected: { version: '1.2.3', license: 'MIT', installCommand: 'pip install tool', updatedAt: '2025-02-01' } },
    { target: { registry: 'crates', name: 'tool' }, url: 'https://crates.io/api/v1/crates/tool',
      row: { crate: { name: 'tool', max_stable_version: '1.2.3', downloads: 500 }, versions: [{ num: '1.2.3', license: 'Apache-2.0' }] },
      expected: { version: '1.2.3', license: 'Apache-2.0', downloads: 500, installCommand: 'cargo add tool' } },
    { target: { registry: 'github', name: 'owner/tool' }, url: 'https://api.github.com/repos/owner/tool',
      row: { full_name: 'owner/tool', stargazers_count: 123, html_url: 'https://github.com/owner/tool', license: { spdx_id: 'ISC' } },
      expected: { stars: 123, repoUrl: 'https://github.com/owner/tool', installCommand: 'git clone https://github.com/owner/tool.git' } },
  ] satisfies Array<{ target: PackageTarget; url: string; row: unknown; expected: object }>

  it.each(fixtures)('normalizes $target.registry with safe URL encoding', async ({ target, url, row, expected }) => {
    const fetch = vi.fn<typeof globalThis.fetch>(async value => String(value) === url
      ? Response.json(row) : Response.json({ downloads: 86 }))
    await expect(createDevCardResolver({ fetch })(target)).resolves.toMatchObject({ name: target.name, registry: target.registry, ...expected })
    expect(fetch.mock.calls[0]?.[0]).toBe(url)
    expect(fetch.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal)
  })

  it('blocks invalid coordinates before HTTP and resolves missing packages as undefined', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(null, { status: 404 }))
    const resolve = createDevCardResolver({ fetch })
    await expect(resolve({ registry: 'github', name: 'owner/..' })).resolves.toBeUndefined()
    expect(fetch).not.toHaveBeenCalled()
    await expect(resolve({ registry: 'pypi', name: 'missing' })).resolves.toBeUndefined()
    expect(fetch).toHaveBeenCalledOnce()
  })

  it('caches resolved package cards and negative-caches 404 misses when a cache is provided', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async value => String(value).includes('missing')
      ? new Response(null, { status: 404 })
      : Response.json({ info: { name: 'httpx', version: '0.28.0' } }))
    const store = new Map<string, string>()
    const cache = {
      get: vi.fn(async (key: string) => store.get(key) ?? null),
      set: vi.fn(async (key: string, value: string) => { store.set(key, value) }),
    }
    const resolve = createDevCardResolver({ fetch, cache })
    const first = await resolve({ registry: 'pypi', name: 'httpx' })
    const second = await resolve({ registry: 'pypi', name: 'httpx' })
    expect(second).toEqual(first)
    expect(cache.set).toHaveBeenCalledWith('search:devcard:v1:pypi:httpx', expect.any(String), 'EX', 3_600)

    await expect(resolve({ registry: 'pypi', name: 'missing' })).resolves.toBeUndefined()
    await expect(resolve({ registry: 'pypi', name: 'missing' })).resolves.toBeUndefined()
    expect(cache.set).toHaveBeenCalledWith('search:devcard:v1:pypi:missing', 'null', 'EX', 600)
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(cache.get).toHaveBeenCalledTimes(2)
  })
})

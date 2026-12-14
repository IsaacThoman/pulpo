import type { FastifyInstance } from 'fastify'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OFFICE_SCHEMA_VERSIONS } from '@pulpo/contracts'

const mocks = vi.hoisted(() => ({
  settings: new Map<string, unknown>(),
  config: {} as Record<string, unknown>,
  converterHealthy: true,
}))
vi.mock('../config.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../config.js')>()
  return { ...actual, getConfig: () => ({ ...actual.getConfig(), ...mocks.config }) }
})
vi.mock('../files/office/converter.js', () => ({
  // The health probe itself is covered by converter.test.ts.
  officeConversionEnabled: vi.fn(async () => Boolean(mocks.config.OFFICE_CONVERTER_URL) && mocks.converterHealthy),
}))
vi.mock('../database/client.js', () => ({ db: {} }))
vi.mock('../redis.js', () => ({ redis: {} }))
vi.mock('../jobs.js', () => ({}))
vi.mock('../responses/events.js', () => ({ publishStateChange: vi.fn() }))
vi.mock('../settings/cache.js', () => ({
  getApplicationSetting: vi.fn(async (key: string) => mocks.settings.get(key)),
  getApplicationSettings: vi.fn(async () => mocks.settings),
}))

const { registerAuthRoutes } = await import('./routes.js')

async function settings(): Promise<Record<string, unknown>> {
  let handler!: () => Promise<Record<string, unknown>>
  const ignore = vi.fn()
  await registerAuthRoutes({
    get: (path: string, ...args: unknown[]) => { if (path === '/api/auth/settings') handler = args.at(-1) as typeof handler },
    post: ignore, patch: ignore, put: ignore, delete: ignore,
  } as unknown as FastifyInstance)
  return handler()
}

describe('Office capabilities in the public settings', () => {
  afterEach(() => {
    mocks.settings.clear()
    mocks.config = {}
    mocks.converterHealthy = true
  })

  it('reports the hosted document kinds with Files, and conversion only with a converter', async () => {
    mocks.config = { OFFICE_CONVERTER_URL: undefined }
    expect(await settings()).toMatchObject({
      filesEnabled: true,
      officeDocKinds: { document: OFFICE_SCHEMA_VERSIONS.document, spreadsheet: OFFICE_SCHEMA_VERSIONS.spreadsheet, presentation: OFFICE_SCHEMA_VERSIONS.presentation },
      officeConversionEnabled: false,
    })
    mocks.config = { OFFICE_CONVERTER_URL: 'https://converter.internal' }
    expect(await settings()).toMatchObject({ officeConversionEnabled: true })
    // A configured converter that is down or refuses our token is not offered.
    mocks.converterHealthy = false
    expect(await settings()).toMatchObject({ officeConversionEnabled: false })
  })

  it('reports no Office documents while Files is off', async () => {
    mocks.settings.set('auth', { filesEnabled: false })
    mocks.config = { OFFICE_CONVERTER_URL: 'https://converter.internal' }
    expect(await settings()).toMatchObject({ filesEnabled: false, officeDocKinds: null, officeConversionEnabled: false })
  })
})

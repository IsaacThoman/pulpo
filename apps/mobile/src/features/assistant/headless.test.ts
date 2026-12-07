import { beforeEach, describe, expect, it, vi } from 'vitest'
import { create } from 'zustand'

const mocks = vi.hoisted(() => ({
  ensureAppStoresHydrated: vi.fn(async () => undefined),
  acquireRealtimeConnection: vi.fn(() => () => undefined),
  models: vi.fn(),
  readAloud: vi.fn(async () => undefined),
  phoneHydrate: vi.fn(async () => undefined),
  uploadAttachment: vi.fn(async () => ({ id: 'attachment-1' })),
  controllers: [] as Array<{ start: ReturnType<typeof vi.fn>; end: ReturnType<typeof vi.fn>; finish: () => void; done: Promise<void> }>,
}))

vi.mock('react-native', () => ({ Platform: { OS: 'android' } }))
vi.mock('expo-crypto', () => ({ randomUUID: () => 'uuid' }))
vi.mock('expo-file-system', () => ({
  File: class {
    exists = true
    size = 2048
    constructor(readonly uri: string) {}
  },
}))
vi.mock('../../api/client', () => ({ apiRequest: vi.fn(), mobileApi: { models: mocks.models } }))
vi.mock('../../data/database', () => ({ cacheNamespace: (origin: string, id: string) => `${origin}|${id}` }))
vi.mock('../../mockup5/src/store/prototypeStore', () => ({ usePrototypeStore: prototype }))
vi.mock('../../providers/appStoreHydration', () => ({ ensureAppStoresHydrated: mocks.ensureAppStoresHydrated }))
vi.mock('../../providers/queryClient', () => ({ getAppQueryClient: () => 'query-client' }))
vi.mock('../../providers/realtimeConnectionManager', () => ({ acquireRealtimeConnection: mocks.acquireRealtimeConnection }))
vi.mock('../../providers/realtimeStore', () => ({ subscribeToChat: vi.fn(), subscribeToResponse: vi.fn(), useRealtimeStore: create(() => ({ snapshots: {} })) }))
vi.mock('../../store/preferences', () => ({ usePreferencesStore: create(() => ({ automaticChatExpiration: '24h', newChatAutoExpire: false, defaultModelId: null, theme: 'system' })) }))
vi.mock('../../store/session', () => ({ useSessionStore: session }))
vi.mock('../chat/api', () => ({ cancelResponse: vi.fn(), continuePastCostLimit: vi.fn(), persistChat: vi.fn(), uploadAttachment: mocks.uploadAttachment }))
vi.mock('../chat/toolActivityPresentation', () => ({ toolActivityPresentation: (tool: string) => ({ label: `Using ${tool}…` }) }))
vi.mock('../phone-tools/service', () => ({ answerPhoneConfirmation: vi.fn(), beginPhoneSession: vi.fn(), endPhoneSession: vi.fn() }))
vi.mock('../phone-tools/store', () => ({ usePhoneToolsStore: phoneTools }))
vi.mock('../speech/playback', () => ({ readAloud: mocks.readAloud, speechPlayback: { stop: vi.fn(), getSnapshot: () => ({ phase: 'idle' }), subscribe: () => () => undefined } }))
vi.mock('./controller', () => ({
  createAssistantController: () => {
    let finish!: () => void
    const done = new Promise<void>((resolve) => { finish = resolve })
    const controller = { start: vi.fn(), end: vi.fn(() => finish()), finish, done }
    mocks.controllers.push(controller)
    return controller
  },
}))

const session = create(() => ({
  status: 'authenticated' as string,
  token: 'token' as string | null,
  user: { id: 'user-1' } as { id: string } | null,
  instanceUrl: 'https://pulpo.test',
}))
const prototype = create(() => ({ models: [] as Array<{ id: string; name: string; enabled: boolean; agentEnabled: boolean }>, phoneToolsAccess: false }))
const phoneTools = create(() => ({ namespace: null as string | null, hydrated: false, settings: {}, hydrate: mocks.phoneHydrate }))

const { createAssistantEnvironment, runAssistantSession } = await import('./headless')

beforeEach(() => {
  vi.clearAllMocks()
  session.setState({ status: 'authenticated', token: 'token', user: { id: 'user-1' }, instanceUrl: 'https://pulpo.test' })
  prototype.setState({ models: [], phoneToolsAccess: false })
  phoneTools.setState({ namespace: null, hydrated: false })
})

describe('assistant environment', () => {
  it('describes the session as an account', () => {
    const env = createAssistantEnvironment()
    expect(env.account()).toEqual({ status: 'signed_in', key: 'https://pulpo.test\nuser-1\ntoken' })
    session.setState({ status: 'hydrating' })
    expect(env.account().status).toBe('loading')
    session.setState({ status: 'pending' })
    expect(env.account()).toEqual({ status: 'pending', key: null })
    session.setState({ status: 'anonymous', token: null, user: null })
    expect(env.account()).toEqual({ status: 'signed_out', key: null })
  })

  it('loads the session, then the account’s phone-tools settings', async () => {
    const env = createAssistantEnvironment()
    await env.hydrate()
    expect(mocks.ensureAppStoresHydrated).toHaveBeenCalledOnce()
    expect(mocks.phoneHydrate).toHaveBeenCalledWith('https://pulpo.test|user-1')
    phoneTools.setState({ namespace: 'https://pulpo.test|user-1', hydrated: true })
    await env.hydrate()
    expect(mocks.phoneHydrate).toHaveBeenCalledOnce()
  })

  it('joins the shared realtime connection with the app’s query client', () => {
    const env = createAssistantEnvironment()
    env.acquireRealtime()
    expect(mocks.acquireRealtimeConnection).toHaveBeenCalledWith({
      instanceUrl: 'https://pulpo.test',
      token: 'token',
      userId: 'user-1',
      namespace: 'https://pulpo.test|user-1',
      queryClient: 'query-client',
    })
    session.setState({ status: 'pending' })
    env.acquireRealtime()
    expect(mocks.acquireRealtimeConnection).toHaveBeenCalledOnce()
  })

  it('uses the catalog the app already has, else asks the server', async () => {
    const env = createAssistantEnvironment()
    mocks.models.mockResolvedValue({ data: [{ id: 'server', name: 'Server', agentEnabled: false }] })
    await expect(env.loadCatalog()).resolves.toEqual({
      models: [{ id: 'server', name: 'Server', enabled: true, agentEnabled: false }],
      phoneToolsAccess: true,
    })
    prototype.setState({ models: [{ id: 'local', name: 'Local', enabled: false, agentEnabled: true }], phoneToolsAccess: false })
    await expect(env.loadCatalog()).resolves.toEqual({
      models: [{ id: 'local', name: 'Local', enabled: false, agentEnabled: true }],
      phoneToolsAccess: false,
    })
    expect(mocks.models).toHaveBeenCalledOnce()
  })

  it('uploads a picked photo like the screenshot, as a JPEG attachment', async () => {
    const env = createAssistantEnvironment()
    await expect(env.api.uploadPhoto('/cache/pulpo-assistant/photo.jpg', 'chat-1')).resolves.toBe('attachment-1')
    expect(mocks.uploadAttachment).toHaveBeenCalledWith(expect.objectContaining({
      name: 'photo.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: 2048,
      uri: 'file:///cache/pulpo-assistant/photo.jpg',
    }), 'chat-1')
    await env.api.uploadScreenshot('file:///cache/screen.jpg', null)
    expect(mocks.uploadAttachment).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'screen.jpg', uri: 'file:///cache/screen.jpg' }), null)
  })

  it('reads aloud from the panel window even though the app is in the background', async () => {
    await createAssistantEnvironment().speech.readAloud('key', 'Hello')
    expect(mocks.readAloud).toHaveBeenCalledWith('key', 'Hello', { fromVisibleWindow: true })
  })
})

describe('runAssistantSession', () => {
  it('runs until the controller is done, and a newer session replaces an older one', async () => {
    mocks.controllers.length = 0
    let firstDone = false
    const first = runAssistantSession().then(() => { firstDone = true })
    expect(mocks.controllers[0]!.start).toHaveBeenCalledOnce()
    const second = runAssistantSession()
    expect(mocks.controllers[0]!.end).toHaveBeenCalledOnce()
    await first
    expect(firstDone).toBe(true)
    expect(mocks.controllers[1]!.start).toHaveBeenCalledOnce()
    mocks.controllers[1]!.finish()
    await second
  })
})

// @vitest-environment jsdom
import { act, createElement, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ComposerSync } from '@pulpo/client-core'
import { emptyComposerState, type ComposerSnapshot, type ComposerState, type ComposerWrite } from '@pulpo/contracts'

const coordinator = vi.hoisted(() => ({ current: null as ComposerSync | null }))
vi.mock('./composerSync', () => ({ mobileComposerSync: () => coordinator.current }))
vi.mock('../../store/preferences', () => ({
  usePreferencesStore: Object.assign(() => true, { getState: () => ({ composerSyncEnabled: true }) }),
}))
import { useComposerSync } from './useComposerSync'
import { composerDraftModel } from './composerDraftModel'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
let root: Root | undefined
let container: HTMLDivElement | undefined
afterEach(async () => {
  await act(async () => root?.unmount())
  container?.remove()
  coordinator.current?.dispose()
})

async function fixture(remoteModel: ComposerState['model'], readGate?: Promise<void>) {
  const localModel = { id: 'model', presets: { effort: 'medium' } }
  const initial: ComposerSnapshot = {
    draftId: 'new', revision: 1, clearedRevision: 0, mutationId: null,
    state: { ...emptyComposerState(), content: 'shared draft', model: remoteModel },
  }
  const snapshots = new Map<string, ComposerSnapshot>([['new', initial]])
  const snapshotFor = (draftId: string): ComposerSnapshot => snapshots.get(draftId) ?? {
    draftId, revision: 0, clearedRevision: 0, mutationId: null, state: emptyComposerState(),
  }
  const writes: ComposerWrite[] = []
  const sync = new ComposerSync({ load: async () => null, save: async () => {} }, 'test')
  coordinator.current = sync
  sync.connect({
    read: async (draftId) => { await readGate; return { ok: true, snapshot: snapshotFor(draftId) } },
    write: async (input) => {
      writes.push(input)
      let snapshot = snapshotFor(input.draftId)
      if (input.baseRevision !== snapshot.revision) return { ok: true, snapshot, conflict: true }
      const revision = snapshot.revision + 1
      snapshot = { ...snapshot, revision, mutationId: input.mutationId,
        clearedRevision: input.clear ? revision : snapshot.clearedRevision,
        state: input.clear ? { ...snapshot.state, content: '', attachments: [] } : { ...snapshot.state, ...input.patch },
      }
      snapshots.set(input.draftId, snapshot)
      return { ok: true, snapshot }
    },
  })
  let state!: ComposerState
  let setState!: (state: ComposerState) => void
  let controls!: ReturnType<typeof useComposerSync>
  function Composer({ draftId }: { draftId: string }) {
    const [value, update] = useState<ComposerState>({ ...emptyComposerState(), model: localModel })
    state = value
    setState = update
    controls = useComposerSync('user', draftId, value, true, false, (remote) => {
      // This catalog only offers "medium". The picker and request can fall back
      // to it while the shared draft holds the other client's full selection.
      const unavailable = remote.model?.id === localModel.id ? null : remote.model
      const { sharedModel } = composerDraftModel(localModel.id, localModel.presets, remote.model?.presets, unavailable)
      update({ ...remote, model: sharedModel })
    })
    return null
  }
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  const render = async (draftId: string) => {
    await act(async () => root!.render(createElement(Composer, { draftId })))
  }
  await render('new')
  return { sync, writes, render, state: () => state, controls: () => controls, snapshot: () => snapshotFor('new'),
    type: async (content: string) => { await act(async () => setState({ ...state, content })) },
    change: async (patch: Partial<ComposerState>) => { await act(async () => setState({ ...state, ...patch })) },
    echo: async (patch: Partial<ComposerState> = {}) => {
      const previous = snapshotFor('new')
      const snapshot = { ...previous, revision: previous.revision + 1, state: { ...previous.state, ...patch } }
      snapshots.set('new', snapshot)
      await act(async () => sync.receive(snapshot))
    },
  }
}

describe('mobile composer submission', () => {
  it('does not admit external imports until the initial shared draft is restored', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const f = await fixture({ id: 'model', presets: {} }, gate)
    expect(f.controls().ready).toBe(false)
    await act(async () => { release(); await gate })
    expect(f.controls().ready).toBe(true)
    expect(f.state().content).toBe('shared draft')
  })

  it('keeps attachment-only submissions hidden until acceptance', async () => {
    const f = await fixture({ id: 'model', presets: { effort: 'medium' } })
    await f.change({ content: '', attachments: [{ id: 'image', name: 'photo.png', mimeType: 'image/png', size: 123 }] })
    const submitted = f.state()
    const revision = await f.sync.prepareSubmission('new', submitted)
    f.controls().skipNextEdit()
    await f.change({ attachments: [] })
    await f.echo()
    expect(f.state().attachments).toEqual([])
    await act(async () => { await f.sync.completeSubmission('new', submitted, revision!) })
    expect(f.state().attachments).toEqual([])
  })
  it('applies a different remote draft while a queued send is pending', async () => {
    const f = await fixture({ id: 'model', presets: { effort: 'medium' } })
    const submitted = f.state()
    const revision = await f.sync.prepareSubmission('new', submitted)
    f.controls().skipNextEdit()
    await f.type('')
    await f.echo({ content: 'new remote draft' })
    expect(f.state().content).toBe('new remote draft')
    await act(async () => { await f.sync.completeSubmission('new', submitted, revision!) })
    expect(f.state().content).toBe('new remote draft')
  })
  it('keeps a queued draft hidden through a delayed sync notification on the same client', async () => {
    const f = await fixture({ id: 'model', presets: { effort: 'medium' } })
    const submitted = f.state()
    const revision = await f.sync.prepareSubmission('new', submitted)
    f.controls().skipNextEdit()
    await f.type('')
    await f.echo()
    expect(f.state().content).toBe('')
    await act(async () => { await f.sync.completeSubmission('new', submitted, revision!) })
    expect(f.state().content).toBe('')
  })
  it('does not resurrect a queued draft when local controls change before acceptance', async () => {
    const f = await fixture({ id: 'model', presets: { effort: 'medium' } })
    const submitted = f.state()
    const revision = await f.sync.prepareSubmission('new', submitted)
    f.controls().skipNextEdit()
    await f.type('')
    await f.change({ agentMode: false })
    expect(f.state().content).toBe('')
    await act(async () => { await f.sync.completeSubmission('new', submitted, revision!) })
    expect(f.snapshot().state).toMatchObject({ content: '', agentMode: false })
    expect(f.state()).toMatchObject({ content: '', agentMode: false })
  })
  it('does not echo an already resolved remote draft', async () => {
    const f = await fixture({ id: 'model', presets: { effort: 'medium' } })
    expect(f.state().content).toBe('shared draft')
    expect(f.writes).toEqual([])
  })
  it.each<NonNullable<ComposerState['model']>>([
    { id: 'model', presets: { effort: 'high', verbosity: 'short' } },
    { id: 'another-model', presets: { effort: 'high' } },
  ])('preserves a peer’s unavailable choices through sync, typing and conditional clear (%j)', async (model) => {
    const f = await fixture(model)
    await f.echo({ model })
    expect(f.writes).toEqual([])
    await f.type('edited here')
    const submitted = f.state()
    let revision: number | null = null
    await act(async () => { revision = await f.sync.prepareSubmission('new', submitted) })
    expect(revision).not.toBeNull()
    expect(f.writes.map(write => write.patch)).toEqual([{ content: 'edited here' }])
    f.controls().skipNextEdit()
    await f.type('')
    await act(async () => { await f.sync.completeSubmission('new', submitted, revision!) })
    expect(f.snapshot().state).toMatchObject({ content: '', model })
    expect(f.writes.filter(write => write.clear)).toHaveLength(1)
    expect(f.writes.some(write => write.patch.model)).toBe(false)
  })
  it('preserves a newer draft typed while a send is pending', async () => {
    const f = await fixture({ id: 'model', presets: {} })
    await f.type('send this')
    const submitted = f.state()
    let revision: number | null = null
    await act(async () => { revision = await f.sync.prepareSubmission('new', submitted) })
    f.controls().skipNextEdit()
    await f.type('')
    await f.type('next message')
    await act(async () => { await f.sync.completeSubmission('new', submitted, revision!) })
    expect(f.snapshot().state.content).toBe('next message')
    expect(f.writes.some((write) => write.clear)).toBe(false)
  })
  it.each<ComposerState['model']>([null, { id: 'model', presets: {} }, { id: 'model', presets: { effort: 'medium' } }])('clears a sent new-chat draft with resolved model defaults (%j)', async (model) => {
    const f = await fixture(model)
    await f.type('send this')
    const submitted = f.state()
    let revision: number | null = null
    await act(async () => { revision = await f.sync.prepareSubmission('new', submitted) })
    expect(revision).not.toBeNull()
    f.controls().skipNextEdit()
    await f.type('')
    await f.render('created-chat')
    await act(async () => { await f.sync.completeSubmission('new', submitted, revision!) })
    expect(f.snapshot().state.content).toBe('')
    expect(f.writes.some((write) => write.draftId === 'new' && write.clear)).toBe(true)
    await f.render('new')
    expect(f.state().content).toBe('')
  })
})


describe('mobile temporary composer isolation', () => {
  it('keeps temporary state local and ignores remote drafts until normal mode resumes', async () => {
    const f = await fixture({ id: 'model', presets: { effort: 'medium' } })
    const before = f.writes.length
    await f.change({ temporary: true })
    expect(f.controls().sync).toBeNull()
    await f.change({ content: 'private mobile draft', agentMode: false,
      attachments: [{ id: 'private', name: 'secret', mimeType: 'text/plain', size: 1 }] })
    await f.echo({ content: 'normal remote draft', temporary: false })
    await act(async () => { await f.sync.flush('new') })
    expect(f.state()).toMatchObject({ temporary: true, content: 'private mobile draft', agentMode: false })
    expect(f.writes).toHaveLength(before)
    await f.change({ temporary: false })
    expect(f.state().content).toBe('normal remote draft')
    expect(f.writes.some((write) => write.patch.content === 'private mobile draft')).toBe(false)
  })

  it('ignores temporary drafts broadcast by older clients', async () => {
    const f = await fixture({ id: 'model', presets: { effort: 'medium' } })
    await f.echo({ temporary: true, content: 'private legacy draft' })
    expect(f.state()).toMatchObject({ temporary: false, content: 'shared draft' })
  })
})

describe('mobile composer draft opening', () => {
  async function open(server: ComposerSnapshot, local: ComposerState) {
    const sync = new ComposerSync({ load: async () => null, save: async () => {} }, 'phone')
    coordinator.current = sync
    sync.connect({
      read: async () => ({ ok: true, snapshot: server }),
      write: async (input) => {
        server = { ...server, revision: server.revision + 1, mutationId: input.mutationId, state: { ...server.state, ...input.patch } }
        return { ok: true, snapshot: server }
      },
    })
    const shared = vi.fn()
    function Composer() {
      const [value, update] = useState(local)
      useComposerSync('user', 'chat', value, true, false, update, false, shared)
      return null
    }
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    await act(async () => root!.render(createElement(Composer)))
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    return shared
  }
  const model = { id: 'model', presets: { effort: 'low' } }

  it('reports another client\'s model choice even when it matches local controls', async () => {
    const shared = await open({ draftId: 'chat', revision: 2, clearedRevision: 0, mutationId: 'web:4', state: { ...emptyComposerState(), model } },
      { ...emptyComposerState(), model })
    expect(shared).toHaveBeenCalled()
  })

  it('does not report a model this client seeded into an unsaved draft', async () => {
    const shared = await open({ draftId: 'chat', revision: 0, clearedRevision: 0, mutationId: null, state: emptyComposerState() },
      { ...emptyComposerState(), model })
    expect(shared).not.toHaveBeenCalled()
  })

  it('keeps controls changed while the local draft loads', async () => {
    let release!: () => void
    const loaded = new Promise<null>((resolve) => { release = () => resolve(null) })
    let server: ComposerSnapshot = { draftId: 'chat', revision: 0, clearedRevision: 0, mutationId: null, state: emptyComposerState() }
    const sync = new ComposerSync({ load: () => loaded, save: async () => {} }, 'phone')
    coordinator.current = sync
    sync.connect({
      read: async () => ({ ok: true, snapshot: server }),
      write: async (input) => {
        server = { ...server, revision: server.revision + 1, mutationId: input.mutationId, state: { ...server.state, ...input.patch } }
        return { ok: true, snapshot: server }
      },
    })
    let state!: ComposerState
    let setState!: (state: ComposerState) => void
    function Composer() {
      const [value, update] = useState<ComposerState>({ ...emptyComposerState(), model: { id: 'model', presets: { effort: 'low' } } })
      state = value
      setState = update
      useComposerSync('user', 'chat', value, true, false, update)
      return null
    }
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    await act(async () => root!.render(createElement(Composer)))
    // Chat history arrives and seeds its presets before storage resolves.
    await act(async () => setState({ ...state, model: { id: 'model', presets: { effort: 'high' } } }))
    await act(async () => { release(); await loaded })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    expect(state.model).toEqual({ id: 'model', presets: { effort: 'high' } })
    expect(server.state.model).toEqual({ id: 'model', presets: { effort: 'high' } })
  })
})

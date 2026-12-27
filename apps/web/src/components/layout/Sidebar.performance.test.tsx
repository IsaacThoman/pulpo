// @vitest-environment jsdom
import { Profiler } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { TooltipProvider } from '@/components/ui/tooltip'
import { sidebarQueryKey } from '@/features/sidebar/cache'
import type { Chat } from '@/lib/types'

vi.mock('@/stores/chat', async () => {
  const { create } = await import('zustand')
  const chats: Chat[] = Array.from({ length: 12 }, (_, index) => ({
    id: `chat-${index}`,
    title: `Conversation ${index}`,
    modelId: 'model',
    messages: [],
    createdAt: index,
    updatedAt: index,
    pinned: false,
    folderId: null,
    sortOrder: index,
    tags: [],
    temporary: false,
    expiresAt: null,
    expired: false,
  }))
  const useChat = create(() => ({
    chats,
    summaryVersion: 0,
    streamingIds: [] as string[],
    responseChatIds: {} as Record<string, string>,
    activeTemporaryChatId: null,
    composerModelId: 'model',
    renameChat: vi.fn(),
    togglePin: vi.fn(),
  }))
  return {
    compareChatOrder: (a: Chat, b: Chat) => a.sortOrder - b.sortOrder || b.createdAt - a.createdAt,
    useChat,
  }
})

vi.mock('@/stores/auth', () => {
  const state = {
    user: null,
    instanceReady: true,
    apiKeysEnabled: false,
    filesEnabled: true,
    billingEnabled: false,
    signOutActiveAccount: vi.fn(async () => false),
  }
  return {
    useAuth: Object.assign((select: (value: typeof state) => unknown) => select(state), {
      getState: () => state,
    }),
  }
})

const spyCounters = vi.hoisted(() => ({ chatRowRenders: 0 }))

vi.mock('@/stores/settings', () => {
  const state = {
    sidebarPins: {},
    set: vi.fn(),
    trashRetention: '30d',
    automaticChatExpiration: '1d',
    chatSortMode: 'default',
    composerSyncEnabled: false,
  }
  return {
    useSettings: Object.assign((select: (value: typeof state) => unknown) => {
      const value = select(state)
      if (value === state.trashRetention) spyCounters.chatRowRenders += 1
      return value
    }, {
      getState: () => state,
      subscribe: () => () => undefined,
    }),
  }
})

const { Sidebar } = await import('./Sidebar')

beforeEach(() => {
  spyCounters.chatRowRenders = 0
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
  })
})

afterEach(cleanup)

describe('Sidebar performance regressions', () => {
  it('handles Shift without re-rendering Sidebar rows and ignores Shift while typing in the composer', () => {
    const onRender = vi.fn()
    render(
      <QueryClientProvider client={new QueryClient()}>
        <TooltipProvider>
          <MemoryRouter initialEntries={['/c/chat-0']}>
            <Profiler id="sidebar" onRender={onRender}>
              <Routes>
                <Route path="*" element={
                  <Sidebar
                    collapsed={false}
                    mobile={false}
                    mobileOpen={false}
                    onToggle={vi.fn()}
                    onNavigate={vi.fn()}
                    onOpenSearch={vi.fn()}
                    onOpenSettings={vi.fn()}
                  />
                } />
              </Routes>
            </Profiler>
            <textarea aria-label="Composer" />
          </MemoryRouter>
        </TooltipProvider>
      </QueryClientProvider>,
    )

    const aside = screen.getByRole('complementary')
    const composer = screen.getByRole('textbox', { name: 'Composer' })
    onRender.mockClear()

    // Typing capital letters in the composer must neither set data-shift-held nor re-render Sidebar.
    composer.focus()
    act(() => {
      fireEvent.keyDown(composer, { key: 'Shift' })
      fireEvent.keyUp(composer, { key: 'Shift' })
    })
    expect(aside.dataset.shiftHeld).toBeUndefined()
    expect(onRender).not.toHaveBeenCalled()

    // Holding Shift outside an editable field toggles data-shift-held via DOM attribute with 0 React re-renders.
    composer.blur()
    act(() => {
      fireEvent.keyDown(window, { key: 'Shift' })
    })
    expect(aside.dataset.shiftHeld).toBe('true')
    expect(onRender).not.toHaveBeenCalled()

    act(() => {
      fireEvent.keyUp(window, { key: 'Shift' })
    })
    expect(aside.dataset.shiftHeld).toBeUndefined()
    expect(onRender).not.toHaveBeenCalled()
  })

  it('mounts row menus lazily only when a row options menu is opened', async () => {
    const client = new QueryClient()
    const readName = vi.fn(() => 'Project')
    client.setQueryData(sidebarQueryKey(undefined), {
      chatsFolderId: 'chats', archiveFolderId: 'archive',
      folders: [{ id: 'project', parentId: 'chats', get name() { return readName() } }],
    })
    render(
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <MemoryRouter initialEntries={['/c/chat-0']}>
            <Routes>
              <Route path="*" element={
                <Sidebar
                  collapsed={false}
                  mobile={false}
                  mobileOpen={false}
                  onToggle={vi.fn()}
                  onNavigate={vi.fn()}
                  onOpenSearch={vi.fn()}
                  onOpenSettings={vi.fn()}
                />
              } />
            </Routes>
          </MemoryRouter>
        </TooltipProvider>
      </QueryClientProvider>,
    )

    // No menu items exist in the DOM while menus are closed.
    expect(screen.queryByRole('menuitem', { name: 'Rename' })).toBeNull()

    const trigger = screen.getByRole('button', { name: 'Options for Conversation 0' })
    fireEvent.keyDown(trigger, { key: 'Enter' })
    expect(await screen.findByRole('menuitem', { name: 'Rename' })).toBeTruthy()

    const move = screen.getByRole('menuitem', { name: 'Move to folder' })
    expect(readName).not.toHaveBeenCalled()
    fireEvent.keyDown(move, { key: 'ArrowRight' })
    expect(await screen.findByRole('menuitem', { name: 'Project' })).toBeTruthy()
    expect(screen.getByRole('menuitem', { name: 'No folder' }).getAttribute('aria-disabled')).toBe('true')
  })

  it('skips re-rendering unchanged ChatRows on route switch', () => {
    const onToggle = vi.fn()
    const onNavigate = vi.fn()
    const onOpenSearch = vi.fn()
    const onOpenSettings = vi.fn()
    render(
      <QueryClientProvider client={new QueryClient()}>
        <TooltipProvider>
          <MemoryRouter initialEntries={['/c/chat-0']}>
            <Routes>
              <Route path="/c/:chatId" element={
                <Sidebar
                  collapsed={false}
                  mobile={false}
                  mobileOpen={false}
                  onToggle={onToggle}
                  onNavigate={onNavigate}
                  onOpenSearch={onOpenSearch}
                  onOpenSettings={onOpenSettings}
                />
              } />
            </Routes>
          </MemoryRouter>
        </TooltipProvider>
      </QueryClientProvider>,
    )

    expect(spyCounters.chatRowRenders).toBe(12)
    spyCounters.chatRowRenders = 0

    // Switching active chat from chat-0 to chat-1 must only re-render those 2 rows, not all 12.
    fireEvent.click(screen.getByRole('link', { name: 'Conversation 1' }))
    expect(spyCounters.chatRowRenders).toBe(2)
  })
})

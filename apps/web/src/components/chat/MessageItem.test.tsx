// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import type { Chat, Message } from '@/lib/types'
import i18n from '@/i18n'
import { TooltipProvider } from '@/components/ui/tooltip'
import { activityDurationMs } from './activity-timing'

const mediaQuery = { matches: false, addEventListener: () => undefined }
const storage = {
  getItem: () => null,
  setItem: () => undefined,
  removeItem: () => undefined,
}
Object.defineProperty(window, 'matchMedia', {
  configurable: true,
  value: () => mediaQuery,
})
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: storage,
})
Object.defineProperty(window, 'localStorage', {
  configurable: true,
  value: storage,
})

const filesApi = vi.hoisted(() => ({ fetchFileChanges: vi.fn() }))
vi.mock('@/features/files/api', async (actual) => ({ ...await actual<object>(), fetchFileChanges: filesApi.fetchFileChanges }))

const { useSettings } = await import('@/stores/settings')

afterEach(cleanup)
beforeEach(() => useSettings.setState({ showReasoning: true }))

const chat: Chat = {
  id: 'chat-1', title: 'Chat', modelId: 'model-1', messages: [],
  createdAt: 1, updatedAt: 1, pinned: false, folderId: null, sortOrder: 0,
  tags: [], temporary: false, expiresAt: null, expired: false,
}

function assistant(overrides: Partial<Message> = {}): Message {
  return {
    id: 'response-1', role: 'assistant', content: '', modelId: 'model-1',
    timestamp: 1, done: true, ...overrides,
  }
}

function user(overrides: Partial<Message> = {}): Message {
  return {
    id: 'response-1:input', role: 'user', content: 'Prompt',
    timestamp: 1, done: true, ...overrides,
  }
}

describe('user message actions', () => {
  it('renders branch navigation after copy, edit, and delete actions', async () => {
    const { MessageItem } = await import('./MessageItem')
    const markup = renderToStaticMarkup(<MessageItem
      chat={chat}
      message={user({ branch: { ids: ['response-1', 'response-2'], index: 1 } })}
      streaming={false}
      onRegenerate={() => undefined}
    />)

    expect(markup.indexOf('aria-label="Copy"')).toBeLessThan(markup.indexOf('aria-label="Previous branch"'))
    expect(markup.indexOf('aria-label="Edit"')).toBeLessThan(markup.indexOf('aria-label="Previous branch"'))
    expect(markup.indexOf('aria-label="Delete message"')).toBeLessThan(markup.indexOf('aria-label="Previous branch"'))
  })

  it('shows Files items the message mentions with its attachments, not in its text', async () => {
    const { MessageItem } = await import('./MessageItem')
    const id = '00000000-0000-4000-8000-0000000000a1'
    const view = render(<QueryClientProvider client={new QueryClient()}><MemoryRouter><TooltipProvider><MessageItem
      chat={chat}
      message={user({ content: `Summarize this\n\n[Launch plan.md](/files/d/${id})` })}
      streaming={false}
      onRegenerate={() => undefined}
    /></TooltipProvider></MemoryRouter></QueryClientProvider>)

    expect(view.getByRole('list', { name: 'Mentioned from Files' }).textContent).toContain('Launch plan.md')
    expect(view.getByText('Summarize this')).toBeTruthy()
    expect(view.queryByRole('link', { name: /Launch plan/ })).toBeNull()
  })

  it('keeps edit enabled while an assistant response is streaming', async () => {
    const { MessageItem } = await import('./MessageItem')
    const streamingChat: Chat = { ...chat, messages: [user(), assistant({ done: false })] }
    const markup = renderToStaticMarkup(<MessageItem
      chat={streamingChat}
      message={user()}
      streaming={false}
      onRegenerate={() => undefined}
    />)

    const editButton = markup.match(/<button[^>]*aria-label="Edit"[^>]*>/)?.[0]
    expect(editButton).toBeDefined()
    expect(editButton).not.toContain(' disabled=""')
  })
})

/** Renders a reply that fails while it is on screen, the only case announced as an alert. */
function renderLiveFailure(MessageItem: typeof import('./MessageItem').MessageItem, failed: Message) {
  const view = render(<MessageItem chat={chat} message={{ ...failed, error: undefined, done: false }} streaming onRegenerate={() => undefined} />)
  view.rerender(<MessageItem chat={chat} message={failed} streaming={false} onRegenerate={() => undefined} />)
  return view
}

describe('insufficient balance notice', () => {
  const balanceErrors = [
    'Insufficient balance for the request',
    'Insufficient balance for metered usage',
    'Insufficient balance for input and the minimum output allowance',
    'Insufficient balance for the maximum request cost',
  ]

  beforeEach(async () => {
    const { useAuth } = await import('@/stores/auth')
    const previous = useAuth.getState().billingEnabled
    useAuth.setState({ billingEnabled: true })
    onTestFinished(() => useAuth.setState({ billingEnabled: previous }))
  })

  it.each(balanceErrors)('links to billing for %s', async (error) => {
    const { MessageItem } = await import('./MessageItem')
    const client = new QueryClient()
    const page = (message: Message) => <QueryClientProvider client={client}><MemoryRouter initialEntries={['/chat']}><Routes>
      <Route path="/chat" element={<MessageItem chat={chat} message={message} streaming={!message.done} onRegenerate={() => undefined} />} />
      <Route path="/billing" element={<p>Billing destination</p>} />
    </Routes></MemoryRouter></QueryClientProvider>
    const view = render(page(assistant({ done: false })))
    view.rerender(page(assistant({ error })))

    expect(view.getByRole('alert').textContent).toContain('You’ve reached your usage limit.')
    expect(view.getByRole('alert').textContent).toContain('Manage your plan or add credits to keep chatting.')
    expect(view.getByRole('alert').textContent).not.toContain(error)
    fireEvent.click(view.getByRole('link', { name: 'View billing' }))
    expect(view.getByText('Billing destination')).toBeDefined()
  })

  it('omits billing guidance when billing is disabled', async () => {
    const { useAuth } = await import('@/stores/auth')
    useAuth.setState({ billingEnabled: false })
    const { MessageItem } = await import('./MessageItem')
    const view = renderLiveFailure(MessageItem, assistant({ error: balanceErrors[0] }))

    expect(view.getByRole('alert').textContent).toBe('You’ve reached your usage limit.')
    expect(view.queryByRole('link')).toBeNull()
  })

  it('preserves unrelated errors without billing guidance', async () => {
    const { MessageItem } = await import('./MessageItem')
    const view = renderLiveFailure(MessageItem, assistant({ error: 'Provider unavailable' }))

    expect(view.getByRole('alert').textContent).toBe('Provider unavailable')
    expect(view.queryByRole('link')).toBeNull()
  })

  it('shows a low-balance warning with Add credits below a completed response when image generation ran out of credits', async () => {
    const { MessageItem } = await import('./MessageItem')
    const client = new QueryClient()
    const outputItems = [
      { id: 'img-1', type: 'pulpo_tool', tool: 'generate_image', status: 'failed', isError: true, errorCode: 'insufficient_balance', output: 'Insufficient balance to generate an image' },
      { type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'I couldn’t generate the image because your balance is too low.' }] },
    ]
    const page = (message: Message) => <QueryClientProvider client={client}><MemoryRouter initialEntries={['/chat']}><Routes>
      <Route path="/chat" element={<MessageItem chat={chat} message={message} streaming={!message.done} onRegenerate={() => undefined} />} />
      <Route path="/billing" element={<p>Billing destination</p>} />
    </Routes></MemoryRouter></QueryClientProvider>
    const view = render(page(assistant({ done: false, content: '', outputItems })))
    expect(view.queryByRole('alert')).toBeNull()

    view.rerender(page(assistant({ done: true, content: 'I couldn’t generate the image because your balance is too low.', outputItems })))
    const alert = view.getByRole('alert')
    expect(alert.textContent).toContain('Your balance was too low to generate an image.')
    expect(alert.textContent).toContain('Add credits or manage your plan to try again.')
    const addCreditsLink = view.getByRole('link', { name: 'Add credits' })
    expect(addCreditsLink.getAttribute('href')).toBe('/billing?topup=1')
    expect(view.getByRole('link', { name: 'View billing' }).getAttribute('href')).toBe('/billing')
  })

  it('omits billing links from the tool low-balance warning when billing is disabled', async () => {
    const { useAuth } = await import('@/stores/auth')
    useAuth.setState({ billingEnabled: false })
    const { MessageItem } = await import('./MessageItem')
    const outputItems = [
      { id: 'img-1', type: 'pulpo_tool', tool: 'generate_image', status: 'failed', isError: true, errorCode: 'insufficient_balance', output: 'Insufficient balance to generate an image' },
      { type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'Could not generate image.' }] },
    ]
    const view = renderLiveFailure(MessageItem, assistant({ content: 'Could not generate image.', outputItems }))
    expect(view.getByRole('alert').textContent).toContain('Your balance was too low to generate an image.')
    expect(view.queryByRole('link')).toBeNull()
  })
})

describe('assistant response metadata', () => {
  beforeEach(() => {
    useSettings.setState({ showResponseCost: false })
  })

  it('hides cost by default while retaining the other response metadata', async () => {
    const { MessageItem } = await import('./MessageItem')
    const { container } = render(<MessageItem
      chat={chat}
      message={assistant({
        content: 'Answer',
        tokensIn: 802,
        tokensOut: 12,
        cost: 0.0042,
        inferenceReferenceCost: 0.0385,
        latencyMs: 932,
      })}
      streaming={false}
      onRegenerate={() => undefined}
    />)

    const text = container.textContent ?? ''
    expect(text).toContain('802→12 tok · 13tok/sec · 932ms')
    expect(text).not.toContain('$0.0042')
    expect(container.querySelector('[data-inference-reference-cost]')).toBeNull()
  })

  it('renders tokens, speed, time, and cost in that order', async () => {
    useSettings.setState({ showResponseCost: true })
    const { MessageItem } = await import('./MessageItem')
    const { container } = render(<MessageItem
      chat={chat}
      message={assistant({
        content: 'Answer',
        tokensIn: 802,
        tokensOut: 12,
        cost: 0.0042,
        latencyMs: 932,
      })}
      streaming={false}
      onRegenerate={() => undefined}
    />)

    expect(container.textContent).toContain('802→12 tok · 13tok/sec · 932ms · $0.0042')
  })

  it('keeps subscription-covered cost neutral with the usage-page tooltip', async () => {
    useSettings.setState({ showResponseCost: true })
    const { MessageItem } = await import('./MessageItem')
    const { container } = render(<TooltipProvider><MessageItem
      chat={chat}
      message={assistant({
        content: 'Answer',
        tokensIn: 802,
        tokensOut: 12,
        cost: 0.0042,
        subscriptionCoveredCost: 0.003,
        latencyMs: 932,
      })}
      streaming={false}
      onRegenerate={() => undefined}
    /></TooltipProvider>)

    const markup = container.innerHTML
    expect(markup).toContain('data-subscription-coverage="partial"')
    expect(markup).not.toContain('text-violet-700')
    expect(markup).toContain('cursor-help')
    expect(markup).toContain('aria-label="$0.0042 · $0.0030 covered by your subscription · $0.0012 charged to balance"')
  })

  it('matches the usage table total and breakdown for subscription-backed inference', async () => {
    useSettings.setState({ showResponseCost: true })
    const { MessageItem } = await import('./MessageItem')
    const { UsageCostBreakdown } = await import('@/components/usage/UsageCostBreakdown')
    const { container } = render(<TooltipProvider>
      <MessageItem
        chat={chat}
        message={assistant({
          content: 'Answer', tokensIn: 2_936, tokensOut: 183,
          cost: 0.0017, inferenceReferenceCost: 0.0385, latencyMs: 18_700,
        })}
        streaming={false}
        onRegenerate={() => undefined}
      />
      <div data-testid="usage-table-cost">
        <UsageCostBreakdown costUsd={0.0017} inferenceReferenceUsd={0.0385} subscriptionCoveredUsd={0} personal />
      </div>
    </TooltipProvider>)

    const annotation = container.querySelector('[data-inference-reference-cost]')
    const tableCost = container.querySelector('[data-testid="usage-table-cost"] [data-inference-reference-cost]')
    expect(annotation?.textContent).toBe('$0.0402')
    expect(annotation?.textContent).toBe(tableCost?.textContent)
    expect(annotation?.getAttribute('aria-label')).toBe('$0.0402 · API equivalent: $0.0385 · Pulpo usage: $0.0017')
    expect(annotation?.getAttribute('aria-label')).toBe(tableCost?.getAttribute('aria-label'))
  })

  it.each([undefined, 0])('uses usage-table precision when inference reference cost is %s', async (inferenceReferenceCost) => {
    useSettings.setState({ showResponseCost: true })
    const { MessageItem } = await import('./MessageItem')
    const { container } = render(<MessageItem
      chat={chat}
      message={assistant({ content: 'Answer', cost: 0.0123, inferenceReferenceCost })}
      streaming={false}
      onRegenerate={() => undefined}
    />)

    expect(container.textContent).toContain('$0.0123')
    expect(container.querySelector('[data-inference-reference-cost]')).toBeNull()
  })
})

describe('activityDurationMs', () => {
  it('attributes only the durations belonging to an activity segment', () => {
    expect(activityDurationMs([
      { kind: 'reasoning', durationMs: 2_400 },
      { kind: 'workspace', workspace: { durationMs: 1_100 } },
      { kind: 'tool', tool: { durationMs: 3_500 } },
    ])).toBe(7_000)

    expect(activityDurationMs([
      { kind: 'reasoning', durationMs: 900 },
    ])).toBe(900)
  })

  it('does not invent a segment duration when timing metadata is absent', () => {
    expect(activityDurationMs([
      { kind: 'reasoning' },
    ])).toBeUndefined()
  })
})

describe('show reasoning preference', () => {
  it.each([false, true])('updates work visibility immediately when streaming is %s', async (streaming) => {
    const { MessageItem } = await import('./MessageItem')
    const { container } = render(<MessageItem
      chat={chat}
      message={assistant({
        done: !streaming,
        content: 'Answer',
        initialResponseDurationMs: 10_000,
        outputItems: [
          { type: 'pulpo_workspace', state: 'ready' },
          { type: 'reasoning', status: 'completed', summary: [{ text: 'Private summary' }] },
          { type: 'pulpo_tool', tool: 'bash', status: 'completed', output: 'Tool output' },
          { type: 'custom_result', value: 'Extra work details' },
          { type: 'message', content: [{ text: 'Answer' }] },
        ],
      })}
      streaming={streaming}
      onRegenerate={() => undefined}
    />)

    expect(container.textContent).toContain('Worked')
    expect(container.textContent).toContain('Extra work details')
    act(() => useSettings.setState({ showReasoning: false }))
    expect(container.textContent).toContain('Answer')
    for (const hidden of ['Worked', 'Thought', 'Private summary', 'Started workspace', 'Tool output', 'Extra work details']) {
      expect(container.textContent).not.toContain(hidden)
    }
    act(() => useSettings.setState({ showReasoning: true }))
    expect(container.textContent).toContain('Worked')
    expect(container.textContent).toContain('Extra work details')
  })

  it('keeps the pending indicator while streaming hidden work without answer text', async () => {
    useSettings.setState({ showReasoning: false })
    const { MessageItem } = await import('./MessageItem')
    const { container } = render(<MessageItem
      chat={chat}
      message={assistant({
        done: false,
        outputItems: [{ type: 'pulpo_tool', tool: 'bash', status: 'running' }],
      })}
      streaming
      onRegenerate={() => undefined}
    />)

    expect(container.querySelector('.animate-bounce')).not.toBeNull()
    expect(container.textContent).not.toContain('Running')
    expect(container.textContent).not.toContain('Working')
  })

  it('keeps cached answer text and terminal errors visible while hiding legacy reasoning', async () => {
    useSettings.setState({ showReasoning: false })
    const { MessageItem } = await import('./MessageItem')
    const { container } = render(<MessageItem
      chat={chat}
      message={assistant({ content: 'Answer', reasoning: 'Private summary', error: 'Generation failed', initialResponseDurationMs: 8_000 })}
      streaming={false}
      onRegenerate={() => undefined}
    />)

    expect(container.textContent).toContain('Answer')
    expect(container.textContent).toContain('Generation failed')
    expect(container.textContent).not.toContain('Thought')
    expect(container.textContent).not.toContain('Private summary')
  })
})

describe('live tool activity presentation', () => {
  it('shows a friendly running label and matching icon', async () => {
    const { MessageItem } = await import('./MessageItem')
    const markup = renderToStaticMarkup(<MessageItem
      chat={chat}
      message={assistant({
        done: false,
        outputItems: [{
          type: 'pulpo_tool', id: 'tool-1', tool: 'web_fetch', status: 'running',
          arguments: { url: 'https://example.com' }, output: '',
        }],
      })}
      streaming
      onRegenerate={() => undefined}
    />)

    expect(markup).toContain('Fetching a webpage…')
    expect(markup).toContain('lucide-globe')
  })

  it('shows generic working copy between tool calls', async () => {
    const { MessageItem } = await import('./MessageItem')
    const markup = renderToStaticMarkup(<MessageItem
      chat={chat}
      message={assistant({
        done: false,
        outputItems: [{
          type: 'pulpo_tool', id: 'tool-1', tool: 'web_search', status: 'completed', output: 'result',
        }],
      })}
      streaming
      onRegenerate={() => undefined}
    />)

    expect(markup).toContain('Working…')
    expect(markup).not.toContain('Running web_search…')
  })
})

describe('recalled chat activity', () => {
  it('summarizes recalled sources in the normal activity disclosure', async () => {
    const { MessageItem } = await import('./MessageItem')
    const markup = renderToStaticMarkup(<MessageItem
      chat={chat}
      message={assistant({
        outputItems: [{
          id: 'response-1:recall', type: 'pulpo_recall', status: 'completed',
          sources: [{
            chat_id: '00000000-0000-4000-8000-000000000001',
            response_id: '00000000-0000-4000-8000-000000000002',
            title: 'Earlier architecture chat', updated_at: '2026-08-27T00:00:00.000Z',
            excerpt: 'Use a parallel index generation during model changes.',
          }],
        }, { type: 'message', content: [{ type: 'output_text', text: 'Answer' }] }],
      })}
      streaming={false}
      onRegenerate={() => undefined}
    />)

    expect(markup).toContain('Recalled from 1 chat')
    expect(markup).not.toContain('Recalled from 1 chat.')
    expect(markup).not.toContain('pulpo recall')
  })

  it('shows dated private excerpts and drafts follow-ups without copying source data', async () => {
    const { MessageItem } = await import('./MessageItem')
    const { registerComposerInsert } = await import('./composer-focus')
    const insert = vi.fn()
    onTestFinished(registerComposerInsert(insert))
    const view = render(<QueryClientProvider client={new QueryClient()}><MemoryRouter><TooltipProvider><MessageItem
      chat={chat}
      message={assistant({
        outputItems: [{
          id: 'response-1:recall', type: 'pulpo_recall', status: 'completed',
          sources: [{
            chat_id: '00000000-0000-4000-8000-000000000001',
            response_id: '00000000-0000-4000-8000-000000000002',
            title: 'Private route', updated_at: '2026-08-27T12:00:00.000Z',
            excerpt: 'Private excerpt',
          }],
        }, { type: 'message', content: [{ type: 'output_text', text: 'Answer' }] }],
      })}
      streaming={false}
      onRegenerate={() => undefined}
    /></TooltipProvider></MemoryRouter></QueryClientProvider>)
    fireEvent.click(view.getByText('Recalled from 1 chat'))
    expect(view.getByText('Private excerpt')).toBeTruthy()
    expect(view.getByText(/Updated .*2026/)).toBeTruthy()
    expect(insert).not.toHaveBeenCalled()
    fireEvent.click(view.getByText('Draft a correction'))
    fireEvent.click(view.getByText('Ask to ignore recalled chats'))
    expect(insert.mock.calls).toEqual([
      [expect.stringContaining('correction')],
      [expect.stringContaining('ignoring recalled chats')],
    ])
    expect(JSON.stringify(insert.mock.calls)).not.toMatch(/Private|00000000/)
  })

  it('uses the plural label for multiple recalled sources', async () => {
    const { MessageItem } = await import('./MessageItem')
    const source = {
      response_id: '00000000-0000-4000-8000-000000000002',
      title: 'Earlier architecture chat', updated_at: '2026-08-27T00:00:00.000Z',
      excerpt: 'Use a parallel index generation during model changes.',
    }
    const markup = renderToStaticMarkup(<MessageItem
      chat={chat}
      message={assistant({
        outputItems: [{
          id: 'response-1:recall', type: 'pulpo_recall', status: 'completed',
          sources: [
            { ...source, chat_id: '00000000-0000-4000-8000-000000000001' },
            { ...source, chat_id: '00000000-0000-4000-8000-000000000003' },
          ],
        }, { type: 'message', content: [{ type: 'output_text', text: 'Answer' }] }],
      })}
      streaming={false}
      onRegenerate={() => undefined}
    />)

    expect(markup).toContain('Recalled from 2 chats')
    expect(markup).not.toContain('Recalled from 2 chats.')
  })

  it('keeps thought and work as the summary when recall accompanies other activity', async () => {
    const { MessageItem } = await import('./MessageItem')
    const recall = {
      id: 'response-1:recall', type: 'pulpo_recall' as const, status: 'completed',
      sources: [{
        chat_id: '00000000-0000-4000-8000-000000000001',
        response_id: '00000000-0000-4000-8000-000000000002',
        title: 'Earlier architecture chat', updated_at: '2026-08-27T00:00:00.000Z',
        excerpt: 'Use a parallel index generation during model changes.',
      }],
    }
    const worked = renderToStaticMarkup(<MessageItem
      chat={chat}
      message={assistant({
        outputItems: [
          recall,
          { type: 'pulpo_tool', id: 'tool-1', tool: 'web_search', status: 'completed', output: 'result' },
          { type: 'message', content: [{ type: 'output_text', text: 'Answer' }] },
        ],
      })}
      streaming={false}
      onRegenerate={() => undefined}
    />)
    const thought = renderToStaticMarkup(<MessageItem
      chat={chat}
      message={assistant({
        outputItems: [
          recall,
          { type: 'reasoning', status: 'completed', summary: [{ type: 'summary_text', text: 'Checked the recalled context' }] },
          { type: 'message', content: [{ type: 'output_text', text: 'Answer' }] },
        ],
      })}
      streaming={false}
      onRegenerate={() => undefined}
    />)

    expect(worked).toContain('Worked')
    expect(worked).not.toContain('Recalled from 1 chat')
    expect(thought).toContain('Thought')
    expect(thought).not.toContain('Recalled from 1 chat')
  })
})

describe('Spanish activity summaries', () => {
  it('translates completed work and reasoning as complete phrases', async () => {
    await i18n.changeLanguage('es-ES')
    try {
      const { MessageItem } = await import('./MessageItem')
      const worked = renderToStaticMarkup(<MessageItem
        chat={chat}
        message={assistant({
          outputItems: [{
            type: 'pulpo_tool', id: 'tool-1', tool: 'web_search', status: 'completed',
            output: 'result', durationMs: 3_000,
          }],
        })}
        streaming={false}
        onRegenerate={() => undefined}
      />)
      const thought = renderToStaticMarkup(<MessageItem
        chat={chat}
        message={assistant({
          outputItems: [{
            type: 'reasoning', status: 'completed', durationMs: 3_000,
            summary: [{ type: 'summary_text', text: 'Resumen' }],
          }],
        })}
        streaming={false}
        onRegenerate={() => undefined}
      />)

      expect(worked).toContain('Trabajó durante 3 segundos')
      expect(thought).toContain('Pensó durante 3 segundos')
      expect(worked).not.toContain('Worked')
      expect(thought).not.toContain('Thought')
    } finally {
      await i18n.changeLanguage('en-US')
    }
  })

  it('translates queued and failed workspace states', async () => {
    await i18n.changeLanguage('es-ES')
    try {
      const { MessageItem } = await import('./MessageItem')
      const queued = renderToStaticMarkup(<MessageItem
        chat={chat}
        message={assistant({
          done: false,
          outputItems: [{ type: 'pulpo_workspace', state: 'waiting', position: 3 }],
        })}
        streaming
        onRegenerate={() => undefined}
      />)
      const expired = renderToStaticMarkup(<MessageItem
        chat={chat}
        message={assistant({
          outputItems: [{ type: 'pulpo_workspace', state: 'expired' }],
        })}
        streaming={false}
        onRegenerate={() => undefined}
      />)

      expect(queued).toContain('Esperando un espacio de trabajo · puesto 3 en la cola')
      expect(expired).toContain('Espacio de trabajo caducado')
      expect(queued).not.toContain('Waiting for workspace')
      expect(expired).not.toContain('Workspace expired')
    } finally {
      await i18n.changeLanguage('en-US')
    }
  })
})

describe('a full-access run on the user\'s computer', () => {
  const connecting = assistant({
    done: false,
    outputItems: [{
      type: 'pulpo_workspace', state: 'provisioning', computer: true, position: 4, startedAt: '2000-01-01T00:00:00.000Z',
      continueWithoutAgentAvailableAt: '2000-01-01T00:00:15.000Z',
    }],
  })

  function withBridge() {
    const desktop = { computer: { changes: { list: async () => [], onChanged: () => () => undefined } } }
    Object.defineProperty(window, 'pulpoDesktop', { configurable: true, value: desktop })
    onTestFinished(() => { delete (window as { pulpoDesktop?: unknown }).pulpoDesktop })
  }

  it('says "this computer" in the desktop app, without a queue or Continue without agent', async () => {
    withBridge()
    const { MessageItem } = await import('./MessageItem')
    const markup = renderToStaticMarkup(<MessageItem chat={chat} message={connecting} streaming onRegenerate={() => undefined} />)

    expect(markup).toContain('Connecting to this computer…')
    expect(markup).not.toContain('queue')
    expect(markup).not.toContain('Continue without agent')
  })

  it('says "your computer" where the bridge is missing', async () => {
    const { MessageItem } = await import('./MessageItem')
    const connectingMarkup = renderToStaticMarkup(<MessageItem chat={chat} message={connecting} streaming onRegenerate={() => undefined} />)
    const failed = renderToStaticMarkup(<MessageItem
      chat={chat}
      message={assistant({ outputItems: [{ type: 'pulpo_workspace', state: 'unavailable', computer: true }] })}
      streaming={false}
      onRegenerate={() => undefined}
    />)

    expect(connectingMarkup).toContain('Connecting to your computer…')
    expect(failed).toContain('Your computer isn&#x27;t connected')
  })

  it('summarizes a PowerShell command like a bash one', async () => {
    const { MessageItem } = await import('./MessageItem')
    const view = render(<MessageItem
      chat={chat}
      message={assistant({
        outputItems: [
          { type: 'pulpo_workspace', state: 'ready', computer: true },
          { type: 'pulpo_tool', id: 't1', tool: 'powershell', status: 'completed', arguments: { command: 'Get-ChildItem\n  -Recurse' } },
        ],
      })}
      streaming={false}
      onRegenerate={() => undefined}
    />)
    fireEvent.click(view.getByRole('button', { name: /Worked/ }))

    expect(view.getByText('Get-ChildItem -Recurse')).toBeTruthy()
    expect(view.getByText('Using your computer')).toBeTruthy()
  })

  it('shows its changes item as a line under the reply, not as raw output', async () => {
    const { MessageItem } = await import('./MessageItem')
    const view = render(<MessageItem
      chat={chat}
      message={assistant({
        content: 'Done',
        outputItems: [{ type: 'pulpo_computer_changes', id: 'cc', session_id: '00000000-0000-4000-8000-000000000001', applied: 0, suggested: 2 }],
      })}
      streaming={false}
      onRegenerate={() => undefined}
    />)

    expect(await view.findByText('Suggested 2 changes on your computer')).toBeTruthy()
    expect(view.container.textContent).not.toContain('pulpo computer changes')
  })
})

describe('workspace continue timing', () => {
  it('shows the action immediately when the server eligibility time has passed', async () => {
    const { MessageItem } = await import('./MessageItem')
    const markup = renderToStaticMarkup(<MessageItem
      chat={chat}
      message={assistant({
        done: false,
        outputItems: [{
          type: 'pulpo_workspace', state: 'waiting', startedAt: '2000-01-01T00:00:00.000Z',
          continueWithoutAgentAvailableAt: '2000-01-01T00:00:15.000Z',
        }],
      })}
      streaming
      onRegenerate={() => undefined}
    />)

    expect(markup).toContain('Continue without agent')
  })

  it('hides the action until the server eligibility time', async () => {
    const { MessageItem } = await import('./MessageItem')
    const markup = renderToStaticMarkup(<MessageItem
      chat={chat}
      message={assistant({
        done: false,
        outputItems: [{
          type: 'pulpo_workspace', state: 'waiting', startedAt: '2999-01-01T00:00:00.000Z',
          continueWithoutAgentAvailableAt: '2999-01-01T00:00:15.000Z',
        }],
      })}
      streaming
      onRegenerate={() => undefined}
    />)

    expect(markup).not.toContain('Continue without agent')
  })
})

describe('agent cost limit pause', () => {
  const pause = {
    id: 'response-1:cost-limit', type: 'pulpo_cost_limit', status: 'awaiting_confirmation', threshold_micros: 1_000_000,
    limit_micros: 1_000_000, cost_micros: 1_250_000, paused_at: '2026-09-24T00:00:00.000Z',
  }

  it('asks to continue or cancel while paused, even with reasoning hidden', async () => {
    useSettings.setState({ showReasoning: false })
    const { useChat } = await import('@/stores/chat')
    const actions: string[] = []
    const { stopStreaming, continuePastCostLimit } = useChat.getState()
    useChat.setState({
      stopStreaming: (id: string) => { actions.push(`stop:${id}`) },
      continuePastCostLimit: async (id: string) => { actions.push(`continue:${id}`) },
    })
    onTestFinished(() => useChat.setState({ stopStreaming, continuePastCostLimit }))
    const { MessageItem } = await import('./MessageItem')
    const view = render(<MessageItem
      chat={chat}
      message={assistant({
        done: false,
        outputItems: [{ type: 'message', content: [{ type: 'output_text', text: 'Working on it' }] }, pause],
      })}
      streaming
      onRegenerate={() => undefined}
    />)

    expect(view.getByRole('status').textContent).toBe('Paused at $1.25, over your $1.00 cost limit')
    expect(view.container.textContent).not.toContain('pulpo cost limit')
    fireEvent.click(view.getByRole('button', { name: 'Continue' }))
    expect(view.getByRole('button', { name: 'Continuing…' })).toHaveProperty('disabled', true)
    fireEvent.click(view.getByRole('button', { name: 'Cancel generation' }))
    expect(actions).toEqual(['continue:response-1', 'stop:response-1'])
  })

  it('shows the pause once, in the work summary header, when reasoning is visible', async () => {
    const { MessageItem } = await import('./MessageItem')
    const view = render(<MessageItem
      chat={chat}
      message={assistant({
        done: false,
        outputItems: [{ type: 'pulpo_tool', id: 'tool-1', tool: 'bash', status: 'completed', output: '42' }, pause],
      })}
      streaming
      onRegenerate={() => undefined}
    />)

    expect(view.getByRole('button', { name: /Paused at \$1\.25, over your \$1\.00 cost limit/ })).toBeTruthy()
    expect(view.container.textContent?.match(/Paused at/g)).toHaveLength(1)
    expect(view.queryByRole('status')).toBeNull()
    expect(view.getByRole('button', { name: 'Continue' })).toBeTruthy()
  })

  it('records the outcome inside the collapsed work summary after the pause resolves', async () => {
    const { MessageItem } = await import('./MessageItem')
    const view = (item: typeof pause, streaming: boolean) => render(<MessageItem
      chat={chat}
      message={assistant({
        done: !streaming,
        content: 'Done',
        outputItems: [
          { type: 'pulpo_tool', id: 'tool-1', tool: 'bash', status: 'completed', output: '42' },
          item,
          { type: 'message', content: [{ type: 'output_text', text: 'Done' }] },
        ],
      })}
      streaming={streaming}
      onRegenerate={() => undefined}
    />)

    const continued = view({ ...pause, status: 'continued' }, false)
    expect(continued.container.textContent).not.toContain('cost limit')
    expect(continued.queryByRole('button', { name: 'Cancel generation' })).toBeNull()
    fireEvent.click(continued.getByRole('button', { name: /Worked/ }))
    expect(continued.container.textContent).toContain('Continued past your $1.00 cost limit')
    cleanup()

    const stopped = view(pause, false)
    fireEvent.click(stopped.getByRole('button', { name: /Worked/ }))
    expect(stopped.container.textContent).toContain('Stopped at your $1.00 cost limit')
  })
})

describe('assistant terminal error rendering', () => {
  it('keeps generated output before an appended terminal error', async () => {
    const { MessageItem } = await import('./MessageItem')
    const markup = renderToStaticMarkup(<MessageItem
      chat={chat}
      message={assistant({
        content: 'Previously generated answer',
        error: '400 Your input exceeds the context window of this model.',
        outputItems: [
          { type: 'reasoning', status: 'completed', summary: [{ type: 'summary_text', text: 'Checked the request' }] },
          { type: 'pulpo_tool', id: 'tool-1', tool: 'search', status: 'completed', output: 'result' },
          { type: 'message', content: [{ type: 'output_text', text: 'Previously generated answer' }] },
          { type: 'custom_result', value: 'extra output' },
        ],
      })}
      streaming={false}
      onRegenerate={() => undefined}
    />)

    expect(markup).toContain('Previously generated answer')
    expect(markup).toContain('400 Your input exceeds the context window')
    expect(markup).toContain('Worked')
    expect(markup.indexOf('Previously generated answer')).toBeLessThan(markup.indexOf('400 Your input exceeds the context window'))
    expect(markup.indexOf('custom result')).toBeLessThan(markup.indexOf('400 Your input exceeds the context window'))
    // An earlier failure is read in place; only a reply failing while open interrupts.
    expect(markup).not.toContain('role="alert"')
  })

  it('alerts when an error-only response fails while open', async () => {
    const { MessageItem } = await import('./MessageItem')
    const view = renderLiveFailure(MessageItem, assistant({ error: 'Generation failed' }))

    expect(view.getByRole('alert').textContent).toBe('Generation failed')
  })

  it('does not alert for a reply the user stopped', async () => {
    const { MessageItem } = await import('./MessageItem')
    const { useChat } = await import('@/stores/chat')
    const id = 'response-stopped'
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}'))
    const view = render(<MessageItem chat={chat} message={assistant({ id, done: false })} streaming onRegenerate={() => undefined} />)
    useChat.getState().stopStreaming(id)
    view.rerender(<MessageItem chat={chat} message={assistant({ id, error: 'Generation cancelled' })} streaming={false} onRegenerate={() => undefined} />)

    expect(view.getByText('Generation cancelled')).toBeDefined()
    expect(view.queryByRole('alert')).toBeNull()
  })
})

describe('message structure', () => {
  it('labels each turn with a heading naming its sender', async () => {
    const { MessageItem } = await import('./MessageItem')
    const view = render(<>
      <MessageItem chat={chat} message={user()} streaming={false} onRegenerate={() => undefined} />
      <MessageItem chat={chat} message={assistant({ content: 'Answer' })} streaming={false} onRegenerate={() => undefined} />
    </>)

    expect(view.getAllByRole('article').map((turn) => turn.getAttribute('aria-labelledby') && document.getElementById(turn.getAttribute('aria-labelledby')!)?.textContent))
      .toEqual(['You said', 'model-1 said'])
    expect(view.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)).toEqual(['You said', 'model-1 said'])
  })

  it('names the editor of a response and the waiting indicator', async () => {
    const { MessageItem } = await import('./MessageItem')
    const view = render(<MessageItem chat={chat} message={assistant({ done: false })} streaming onRegenerate={() => undefined} />)
    expect(view.getByText('Thinking…').className).toContain('sr-only')

    view.rerender(<MessageItem chat={chat} message={assistant({ content: 'Answer' })} streaming={false} onRegenerate={() => undefined} />)
    fireEvent.click(view.getByRole('button', { name: 'Edit response' }))
    expect(view.getByRole('textbox', { name: 'Edit response' })).toBeDefined()
  })
})

describe('assistant streaming caret', () => {
  it('shows the caret when streaming text is the timeline frontier', async () => {
    const { MessageItem } = await import('./MessageItem')
    const markup = renderToStaticMarkup(<MessageItem
      chat={chat}
      message={assistant({
        content: 'Writing the answer',
        outputItems: [
          { type: 'message', content: [{ type: 'output_text', text: 'Writing the answer' }] },
        ],
      })}
      streaming
      onRegenerate={() => undefined}
    />)

    expect(markup).toContain('stream-caret')
  })

  it('hides the caret when running tool activity follows text', async () => {
    const { MessageItem } = await import('./MessageItem')
    const markup = renderToStaticMarkup(<MessageItem
      chat={chat}
      message={assistant({
        content: 'Let me check that.',
        outputItems: [
          { type: 'message', content: [{ type: 'output_text', text: 'Let me check that.' }] },
          { type: 'pulpo_tool', id: 'tool-1', tool: 'search', status: 'running', output: '' },
        ],
      })}
      streaming
      onRegenerate={() => undefined}
    />)

    expect(markup).not.toContain('stream-caret')
  })

  it('shows the caret on text emitted after tool activity', async () => {
    const { MessageItem } = await import('./MessageItem')
    const markup = renderToStaticMarkup(<MessageItem
      chat={chat}
      message={assistant({
        content: 'Here is what I found.',
        outputItems: [
          { type: 'pulpo_tool', id: 'tool-1', tool: 'search', status: 'completed', output: 'result' },
          { type: 'message', content: [{ type: 'output_text', text: 'Here is what I found.' }] },
        ],
      })}
      streaming
      onRegenerate={() => undefined}
    />)

    expect(markup).toContain('stream-caret')
  })

  it('hides the caret when the response is complete', async () => {
    const { MessageItem } = await import('./MessageItem')
    const markup = renderToStaticMarkup(<MessageItem
      chat={chat}
      message={assistant({
        content: 'The answer is complete.',
        outputItems: [
          { type: 'message', content: [{ type: 'output_text', text: 'The answer is complete.' }] },
        ],
      })}
      streaming={false}
      onRegenerate={() => undefined}
    />)

    expect(markup).not.toContain('stream-caret')
  })
})

describe('initial server receipt timing', () => {
  it('uses the full initial wait and preserves subsequent work durations', async () => {
    const { MessageItem } = await import('./MessageItem')
    const markup = renderToStaticMarkup(<MessageItem chat={chat} onRegenerate={() => undefined} streaming
      message={assistant({
        done: false, initialResponseDurationMs: 10_000,
        outputItems: [
          { type: 'reasoning', status: 'completed', summary: [{ text: 'Plan' }], durationMs: 2_000 },
          { type: 'pulpo_tool', status: 'completed', tool: 'web_search', durationMs: 1_000 },
          { type: 'message', content: [{ type: 'output_text', text: 'First reply' }] },
          { type: 'pulpo_tool', status: 'completed', tool: 'web_search', durationMs: 4_000 },
          { type: 'message', content: [{ type: 'output_text', text: 'Final reply' }] },
        ],
      })} />)
    expect(markup).toContain('Worked for 10 seconds')
    expect(markup).toContain('Worked for 4 seconds')
    expect(markup).not.toContain('Worked for 3 seconds')
  })

  it('folds interim replies into one work block once the response completes', async () => {
    const { MessageItem } = await import('./MessageItem')
    const { container } = render(<MessageItem chat={chat} onRegenerate={() => undefined} streaming={false}
      message={assistant({
        content: 'Final reply', initialResponseDurationMs: 2_000, requestReceivedAt: '2026-01-01T00:00:00.000Z',
        outputItems: [
          { type: 'reasoning', status: 'completed', summary: [{ text: 'Plan' }], durationMs: 1_000 },
          { type: 'message', content: [{ type: 'output_text', text: 'One sec' }] },
          { type: 'pulpo_tool', status: 'completed', tool: 'web_search', startedAt: '2026-01-01T00:00:03.000Z', durationMs: 4_000 },
          { type: 'message', content: [{ type: 'output_text', text: 'Final reply' }] },
        ],
      })} />)
    const triggers = container.querySelectorAll('[data-slot="collapsible-trigger"]')
    expect(triggers).toHaveLength(1)
    expect(triggers[0]?.textContent).toContain('Worked for 7 seconds')
    expect(container.textContent).not.toContain('One sec')
    expect(container.textContent).toContain('Final reply')

    fireEvent.click(triggers[0]!)
    expect(container.textContent).toContain('One sec')
  })

  it.each([true, false])('hides timing-only labels with reasoning visibility %s', async (showReasoning) => {
    useSettings.setState({ showReasoning })
    const { MessageItem } = await import('./MessageItem')
    const { container } = render(<MessageItem chat={chat} onRegenerate={() => undefined} streaming={false}
      message={assistant({ content: 'Reply', initialResponseDurationMs: 10_000 })} />)
    expect(container.textContent).not.toContain('Thought')
    expect(container.textContent).toContain('Reply')
  })

  it('retains errors without inventing activity when no reply was emitted', async () => {
    const { MessageItem } = await import('./MessageItem')
    const markup = renderToStaticMarkup(<MessageItem chat={chat} onRegenerate={() => undefined} streaming={false}
      message={assistant({ error: 'Generation failed', initialResponseDurationMs: 8_000 })} />)
    expect(markup).not.toContain('Thought')
    expect(markup).toContain('Generation failed')
  })

  it.each([false, true])('hides timing for empty reasoning output when streaming is %s', async (streaming) => {
    const { MessageItem } = await import('./MessageItem')
    const markup = renderToStaticMarkup(<MessageItem chat={chat} onRegenerate={() => undefined} streaming={streaming}
      message={assistant({
        done: !streaming, initialResponseDurationMs: 10_000,
        outputItems: [
          { type: 'reasoning', status: 'completed', summary: [] },
          { type: 'message', content: [{ type: 'output_text', text: 'Reply' }] },
        ],
      })} />)
    expect(markup).not.toContain('Thought')
    expect(markup).toContain('Reply')
  })

  it('keeps the full initial wait for actual reasoning', async () => {
    const { MessageItem } = await import('./MessageItem')
    const markup = renderToStaticMarkup(<MessageItem chat={chat} onRegenerate={() => undefined} streaming={false}
      message={assistant({
        initialResponseDurationMs: 10_000,
        outputItems: [
          { type: 'reasoning', status: 'completed', summary: [{ text: 'Plan' }], durationMs: 2_000 },
          { type: 'message', content: [{ type: 'output_text', text: 'Reply' }] },
        ],
      })} />)
    expect(markup).toContain('Thought for 10 seconds')
    expect(markup).toContain('Reply')
  })
})


describe('view_image tool details', () => {
  it('expands preview-only tools and preserves arguments and text output for regular image reads', async () => {
    const { MessageItem } = await import('./MessageItem')
    const imagePreview = { attachmentId: '00000000-0000-4000-8000-000000000001', name: 'chart.png.webp', mimeType: 'image/webp', sizeBytes: 100 }
    const { container, getByText, queryByText } = render(<TooltipProvider><MessageItem
      chat={chat}
      message={assistant({ outputItems: [
        { id: 'view-1', type: 'pulpo_tool', tool: 'view_image', status: 'completed', imagePreview },
        { id: 'view-2', type: 'pulpo_tool', tool: 'view_image', status: 'completed', arguments: { path: '/tmp/chart.png' }, output: 'Viewed chart.png', imagePreview },
      ] })}
      streaming={false}
      onRegenerate={() => undefined}
    /></TooltipProvider>)
    fireEvent.click(getByText(/^Worked/))
    const tools = [...container.querySelectorAll('button')].filter((button) => button.textContent?.includes('view_image'))
    expect(tools).toHaveLength(2)
    expect(queryByText('Image preview unavailable')).toBeNull()
    fireEvent.click(tools[0]!)
    expect(getByText('Image preview unavailable')).toBeTruthy()
    fireEvent.click(tools[0]!)
    expect(queryByText('Image preview unavailable')).toBeNull()
    fireEvent.click(tools[1]!)
    expect(getByText('Viewed chart.png')).toBeTruthy()
    expect(container.querySelector('pre')?.textContent).toContain('/tmp/chart.png')
  })
})

describe('context compaction details', () => {
  const text = (value: string) => ({ type: 'message', content: [{ type: 'output_text', text: value }] })
  const compaction = (overrides: Record<string, unknown>) => ({
    id: 'response-1:compaction:agent_mid_run:1', type: 'pulpo_compaction', phase: 'agent_mid_run', status: 'completed',
    model_id: 'model-1', estimated_tokens: 120_000, threshold_tokens: 115_200, summary: 'Summary of the work so far',
    started_at: '2026-10-13T00:00:00.000Z', duration_ms: 1_200, ...overrides,
  })
  const expand = async (item: Record<string, unknown>) => {
    const { MessageItem } = await import('./MessageItem')
    const view = render(<TooltipProvider><MessageItem
      chat={chat}
      message={assistant({ outputItems: [text('Before'), item, text('After')] })}
      streaming={false}
      onRegenerate={() => undefined}
    /></TooltipProvider>)
    fireEvent.click(view.getByText(/^Worked for/))
    fireEvent.click(view.getByText('Compacted context'))
    return view
  }

  it('shows the context size before and after and the kept user messages', async () => {
    const { getByText } = await expand(compaction({
      strategy: 'user_messages', tokens_after: 24_000, token_source: 'usage',
      retained_turns: [{ role: 'user', content: 'Keep the Postgres schema' }],
      retained_context: [], retained_context_turns: [],
    }))

    expect(getByText('Context: 120.0K → 24.0K tokens')).toBeTruthy()
    expect(getByText('Keep the Postgres schema')).toBeTruthy()
    expect(getByText('Summary of the work so far')).toBeTruthy()
  })

  it('expands items without retained turns or token counts', async () => {
    const { getByText, queryByText } = await expand(compaction({}))

    expect(getByText('Summary of the work so far')).toBeTruthy()
    expect(queryByText('Kept verbatim')).toBeNull()
    expect(queryByText(/^Context:/)).toBeNull()
  })
})

describe('read aloud actions', () => {
  it('adds read aloud immediately after regenerate and supports user messages', async () => {
    const { MessageItem } = await import('./MessageItem')
    const result = render(<TooltipProvider><MessageItem chat={chat} message={assistant({ content: 'Hello' })} streaming={false} onRegenerate={() => undefined} /></TooltipProvider>)
    const labels = [...result.container.querySelectorAll('button[aria-label]')].map(button => button.getAttribute('aria-label'))
    expect(labels.indexOf('Read aloud')).toBe(labels.indexOf('Regenerate') + 1)
    result.rerender(<TooltipProvider><MessageItem chat={chat} message={user({ content: 'Read my prompt' })} streaming={false} onRegenerate={() => undefined} /></TooltipProvider>)
    expect(result.getByRole('button', { name: 'Read aloud' })).toBeTruthy()
  })
  it('does not offer speech for streaming or code-only assistant messages', async () => {
    const { MessageItem } = await import('./MessageItem')
    for (const message of [assistant({ content: 'Still writing', done: false }), assistant({ content: '```js\nsecret()\n```' })]) {
      const result = render(<TooltipProvider><MessageItem chat={chat} message={message} streaming={!message.done} onRegenerate={() => undefined} /></TooltipProvider>)
      expect(result.queryByRole('button', { name: 'Read aloud' })).toBeNull(); result.unmount()
    }
  })
})

it('retains an unsaved assistant edit across virtual row remounts and clears it on cancel', async () => {
  const { MessageItem } = await import('./MessageItem')
  const editDrafts = new Map<string, string>()
  const message = assistant({ content: 'Original answer' })
  const row = () => <TooltipProvider><MessageItem chat={chat} message={message} streaming={false} onRegenerate={() => {}} editDrafts={editDrafts} /></TooltipProvider>
  const first = render(row())
  fireEvent.click(first.getByRole('button', { name: 'Edit response' }))
  fireEvent.change(first.getByRole('textbox'), { target: { value: 'Keep this unsaved edit' } })
  first.unmount()
  const remounted = render(row())
  expect((remounted.getByRole('textbox') as HTMLTextAreaElement).value).toBe('Keep this unsaved edit')
  expect(document.activeElement).not.toBe(remounted.getByRole('textbox'))
  fireEvent.click(remounted.getByRole('button', { name: 'Cancel' }))
  expect(editDrafts.size).toBe(0)
  expect(remounted.getByText('Original answer')).toBeTruthy()
})

describe('Files changes under a reply', () => {
  const item = { type: 'pulpo_file_changes', id: 'file-changes', count: 1 }

  it('lists what a finished reply changed instead of showing the raw output item', async () => {
    filesApi.fetchFileChanges.mockResolvedValue({
      changes: [{ id: 'c1', nodeId: 'n1', name: 'Plan.md', nodeKind: 'doc', mimeType: null, kind: 'update', mode: 'write', status: 'applied', available: true }],
      canUndo: true,
      canRedo: false,
    })
    const [{ MessageItem }, { useAuth }] = await Promise.all([import('./MessageItem'), import('@/stores/auth')])
    useAuth.setState({ user: { id: 'user' } } as never)
    onTestFinished(() => useAuth.setState({ user: null }))
    const view = render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <TooltipProvider><MessageItem chat={chat} message={assistant({ content: 'Done', outputItems: [item] })} streaming={false} onRegenerate={() => undefined} /></TooltipProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    expect(await view.findByText('Changed 1 item')).toBeTruthy()
    expect(filesApi.fetchFileChanges).toHaveBeenCalledWith('response-1')
    expect(view.container.textContent).not.toContain('pulpo file changes')
  })

  it('waits for the reply to finish', async () => {
    const { MessageItem } = await import('./MessageItem')
    const markup = renderToStaticMarkup(<MessageItem chat={chat} message={assistant({ content: 'Working', done: false, outputItems: [item] })} streaming onRegenerate={() => undefined} />)
    expect(markup).not.toContain('pulpo file changes')
    expect(markup).not.toContain('data-file-changes')
  })

  it('labels pulpo files commands in the activity', async () => {
    const { MessageItem } = await import('./MessageItem')
    const markup = renderToStaticMarkup(<MessageItem
      chat={chat}
      message={assistant({
        done: false,
        outputItems: [{ type: 'pulpo_tool', id: 'tool-1', tool: 'bash', status: 'running', arguments: { command: 'cd /workspace/files && pulpo files push' } }],
      })}
      streaming
      onRegenerate={() => undefined}
    />)
    expect(markup).toContain('Saving to Files…')
  })
})

describe('the workspace screen on a reply', () => {
  const appStep = { type: 'pulpo_tool', id: 'tool-1', tool: 'app_click', status: 'completed', arguments: { app: 'Chromium', element: 4 } }
  const reply = (workspace: Record<string, unknown>, tools: unknown[] = [appStep], overrides: Partial<Message> = {}) => assistant({
    content: 'Done.',
    outputItems: [{ type: 'pulpo_workspace', state: 'ready', ...workspace }, ...tools],
    ...overrides,
  })

  async function offered(on: boolean) {
    const { useCatalog } = await import('@/stores/catalog')
    const { useAuth } = await import('@/stores/auth')
    const catalog = useCatalog.getState().workspaceScreen
    const authUser = useAuth.getState().user
    useCatalog.setState({ workspaceScreen: on })
    useAuth.setState({ user: { id: 'user-1' } as never })
    onTestFinished(() => {
      useCatalog.setState({ workspaceScreen: catalog })
      useAuth.setState({ user: authUser })
    })
  }

  it('offers Open screen on a cloud reply that used the app tools, running or finished', async () => {
    await offered(true)
    const { MessageItem } = await import('./MessageItem')
    const finished = render(<MessageItem chat={chat} message={reply({})} streaming={false} onRegenerate={() => undefined} />)
    expect(finished.queryByRole('button', { name: 'Open screen' })).toBeTruthy()
    finished.unmount()
    const running = render(<MessageItem
      chat={chat}
      message={reply({}, [{ ...appStep, status: 'running' }], { content: '', done: false })}
      streaming
      onRegenerate={() => undefined}
    />)
    expect(running.queryByRole('button', { name: 'Open screen' })).toBeTruthy()
  })

  it('does not offer it on the user\'s own computer, without app tools, or with the screen turned off', async () => {
    await offered(true)
    const { MessageItem } = await import('./MessageItem')
    const offers = (message: Message) => {
      const view = render(<MessageItem chat={chat} message={message} streaming={false} onRegenerate={() => undefined} />)
      const found = Boolean(view.queryByRole('button', { name: 'Open screen' }))
      view.unmount()
      return found
    }
    expect(offers(reply({}))).toBe(true)
    expect(offers(reply({ computer: true }))).toBe(false)
    expect(offers(reply({}, [{ type: 'pulpo_tool', id: 'tool-2', tool: 'bash', status: 'completed', arguments: { command: 'ls' } }]))).toBe(false)

    await act(async () => { await offered(false) })
    expect(offers(reply({}))).toBe(false)
  })
})

describe('continuing failed or stopped agent responses', () => {
  const chat = { id: 'chat-1', expired: false, modelId: 'model-1' }
  const toolItem = {
    id: 'call-1',
    type: 'pulpo_tool',
    tool: 'web_search',
    arguments: { query: 'Mac mini M5 Pro' },
    status: 'completed',
    output: 'Apple Store pricing',
  }

  it('offers Continue and Start over beside View billing when an agent run runs out of credits mid-loop', async () => {
    const { MessageItem } = await import('./MessageItem')
    const { MemoryRouter } = await import('react-router-dom')
    const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query')
    const { useAuth } = await import('@/stores/auth')
    const previousBilling = useAuth.getState().billingEnabled
    useAuth.setState({ billingEnabled: true })
    onTestFinished(() => { useAuth.setState({ billingEnabled: previousBilling }) })

    const onContinue = vi.fn()
    const onRegenerate = vi.fn()
    const view = render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <MessageItem
            chat={chat}
            message={{
              id: 'resp-1',
              role: 'assistant',
              content: '',
              modelId: 'model-1',
              timestamp: 1,
              done: true,
              status: 'failed',
              agentMode: true,
              canContinue: true,
              error: 'Insufficient balance for input and the minimum output allowance',
              outputItems: [toolItem],
            }}
            streaming={false}
            onContinue={onContinue}
            onRegenerate={onRegenerate}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    )

    fireEvent.click(view.getByRole('button', { name: 'Continue' }))
    expect(onContinue).toHaveBeenCalledWith('resp-1')
    expect(view.getByRole('link', { name: 'View billing' })).toBeTruthy()
    fireEvent.click(view.getByRole('button', { name: 'Start over' }))
    expect(onRegenerate).toHaveBeenCalledWith('resp-1')
    view.unmount()
  })

  it('offers Continue and Start over on non-balance errors and stopped runs with saved progress, but not without progress', async () => {
    const { MessageItem } = await import('./MessageItem')
    const onContinue = vi.fn()
    const onRegenerate = vi.fn()

    const stoppedView = render(
      <MessageItem
        chat={chat}
        message={{
          id: 'resp-stopped',
          role: 'assistant',
          content: '',
          modelId: 'model-1',
          timestamp: 1,
          done: true,
          status: 'cancelled',
          agentMode: true,
          outputItems: [toolItem],
        }}
        streaming={false}
        onContinue={onContinue}
        onRegenerate={onRegenerate}
      />,
    )
    expect(stoppedView.getByText('Response stopped before completion.')).toBeTruthy()
    fireEvent.click(stoppedView.getByRole('button', { name: 'Continue' }))
    expect(onContinue).toHaveBeenCalledWith('resp-stopped')
    stoppedView.unmount()

    const noProgressView = render(
      <MessageItem
        chat={chat}
        message={{
          id: 'resp-empty',
          role: 'assistant',
          content: '',
          modelId: 'model-1',
          timestamp: 1,
          done: true,
          status: 'failed',
          error: 'Upstream timed out',
          outputItems: [],
        }}
        streaming={false}
        onContinue={onContinue}
        onRegenerate={onRegenerate}
      />,
    )
    expect(noProgressView.queryByRole('button', { name: 'Continue' })).toBeNull()
    noProgressView.unmount()
  })
})

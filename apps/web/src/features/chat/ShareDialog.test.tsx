// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'

vi.hoisted(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: () => ({ matches: false, addEventListener: () => undefined }),
  })
})
const request = vi.hoisted(() => vi.fn())
const shareChat = vi.hoisted(() => vi.fn(async () => 'https://example.test/share/token'))
vi.mock('@/stores/chat', () => ({ useChat: { getState: () => ({ shareChat }) } }))
vi.mock('@/lib/api', async (original) => ({ ...await original<typeof import('@/lib/api')>(), apiRequest: request }))

const { default: ShareDialog } = await import('./ShareDialog')
const preview = {
  chat: { id: 'chat', title: 'My chat', modelId: 'Pulpo', createdAt: '2026-08-20T12:00:00.000Z' },
  responses: ['First', 'Second'].map((id) => ({
    id, modelId: 'Pulpo', model: null, status: 'completed', createdAt: '2026-08-20T12:00:01.000Z',
    input: [{ role: 'user', content: id }],
    output: [{ type: 'message', content: [{ type: 'output_text', text: `${id} answer` }] }],
  })),
}
const writeText = vi.fn(async () => undefined)
beforeEach(() => {
  vi.clearAllMocks()
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
  request.mockResolvedValueOnce({ preview, revision: 'reviewed' }).mockResolvedValueOnce({
    data: [{ share: { id: 'old', mode: 'live', createdAt: preview.chat.createdAt } }],
  })
  render(<MemoryRouter><ShareDialog chatId="chat" /></MemoryRouter>)
})
afterEach(cleanup)

describe('public share review', () => {
  it('shows the selected prefix and creates a snapshot only on confirmation', async () => {
    await screen.findByText('Second answer')
    expect(shareChat).not.toHaveBeenCalled()
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'First' } })
    expect(screen.queryByText('Second answer')).toBeNull()
    expect(screen.getByText('First answer')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Create snapshot' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('https://example.test/share/token'))
    expect(shareChat).toHaveBeenCalledWith('chat', { mode: 'snapshot', revision: 'reviewed', throughResponseId: 'First' })
  })

  it('keeps the selected cutoff after a stale preview and requires a new choice when it disappears', async () => {
    await screen.findByText('Second answer')
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'First' } })
    shareChat.mockRejectedValueOnce(new Error('Chat changed'))
    fireEvent.click(screen.getByRole('button', { name: 'Create snapshot' }))
    await screen.findByText('Chat changed')
    request.mockResolvedValueOnce({ preview, revision: 'new' }).mockResolvedValueOnce({ data: [] })
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    await screen.findByText('First answer')
    expect(screen.queryByText('Second answer')).toBeNull()
    request.mockResolvedValueOnce({ preview: { ...preview, responses: preview.responses.slice(1) }, revision: 'changed' })
      .mockResolvedValueOnce({ data: [] })
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    await screen.findByText('Choose a reply')
    expect((screen.getByRole('button', { name: 'Create snapshot' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'Second' } })
    await screen.findByText('Second answer')
  })

  it('discloses ongoing updates only after opting into live sharing', async () => {
    await screen.findByText('Second answer')
    fireEvent.click(screen.getByRole('switch'))
    expect(screen.getByText(/future replies/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Create live link' }))
    await waitFor(() => expect(shareChat).toHaveBeenCalledWith('chat', { mode: 'live', revision: 'reviewed' }))
  })

  it('reviews and revokes a legacy link without creating a new token', async () => {
    request.mockResolvedValueOnce({ ...preview, chat: { ...preview.chat, title: 'Published' } })
    fireEvent.click(await screen.findByRole('button', { name: 'Review' }))
    await screen.findByText('Published')
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    fireEvent.click(screen.getByRole('button', { name: 'Revoke' }))
    await waitFor(() => expect(screen.queryByText('Active links')).toBeNull())
    expect(request).toHaveBeenCalledWith('/api/chat-shares/old', { method: 'DELETE' })
    expect(shareChat).not.toHaveBeenCalled()
  })
})

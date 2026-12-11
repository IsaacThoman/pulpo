import { create } from 'zustand'

export type ShareTarget = { chatId: string; responseId?: string }
export const useShareTarget = create<{ target: ShareTarget | null }>(() => ({ target: null }))

export function openSharePreview(chatId: string, responseId?: string) {
  useShareTarget.setState({ target: { chatId, responseId } })
}

export function closeSharePreview() { useShareTarget.setState({ target: null }) }

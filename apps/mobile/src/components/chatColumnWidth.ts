import { createContext } from 'react'

/**
 * The width of the open chat's message column on Android, which inline math in its messages is
 * sized against until the text is measured; null outside a chat.
 */
export const ChatColumnWidthContext = createContext<number | null>(null)

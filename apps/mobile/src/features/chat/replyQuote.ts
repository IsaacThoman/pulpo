import { createContext } from 'react'

/**
 * Android's Reply: quotes a message at the top of the open chat's draft. Null where there is no
 * draft to quote into: a chat that can't be continued, or while a sent message is being edited.
 */
export const ReplyComposerContext = createContext<((quote: string) => void) | null>(null)

/** The draft with `quote` above what was typed, which follows after a blank line. */
export function quoteDraftText(draft: string, quote: string): string {
  return `${quote}\n\n${draft.replace(/^\s+/, '')}`
}

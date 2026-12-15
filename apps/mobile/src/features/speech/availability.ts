import { speechText } from '@pulpo/client-core'

type SpeakableMessage = { role: 'user' | 'assistant'; status?: string }

const SETTLED_STATUSES = new Set(['completed', 'complete', 'failed', 'stopped'])
const hasSpokenText = new WeakMap<SpeakableMessage, boolean>()

/**
 * Read aloud is offered for sent messages and settled replies that leave words to speak once their
 * Markdown is reduced to speech. A streaming reply is never lexed, and each message object at most once.
 */
export function canReadMessageAloud(message: SpeakableMessage, readable: string): boolean {
  if (message.role !== 'user' && message.status && !SETTLED_STATUSES.has(message.status)) return false
  let speakable = hasSpokenText.get(message)
  if (speakable === undefined) {
    speakable = Boolean(speechText(readable))
    hasSpokenText.set(message, speakable)
  }
  return speakable
}

/** Reading a spoken yes/no answer to a phone confirmation ("Call Mom?" → "yeah, call her"). */

export type VoiceDecision = 'allow' | 'deny' | 'unclear'

/** Plain agreement. */
const YES_PHRASES = [
  'yes', 'yeah', 'yea', 'yep', 'yup', 'ya', 'sure', 'ok', 'okay', 'alright', 'all right', 'confirm', 'confirmed',
  'allow', 'approve', 'approved', 'of course', 'absolutely', 'definitely', 'correct', 'affirmative', 'sounds good',
  'please do', 'that s right', 'thats right',
]
/** Asking for the action itself; a negation in front ("don't call her") turns these into a no. */
const ACTION_PHRASES = ['do it', 'go ahead', 'go for it', 'proceed', 'continue', 'call', 'send', 'send it', 'open it', 'start']
const NO_PHRASES = [
  'no', 'nope', 'nah', 'cancel', 'stop', 'deny', 'never mind', 'nevermind', 'not now', 'no way', 'forget it', 'abort',
  'negative', 'don t', 'dont', 'do not', 'not',
]
const NEGATIONS = ['don t', 'dont', 'do not', 'not', 'never']
/** Longer utterances are probably not a plain answer ("yes but first tell me…"). */
const MAX_WORDS = 8

function words(text: string): string[] {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\bo\.k\b\.?/g, 'ok')
    // Apostrophes split words, so "don't" and "don’t" both read as "don t".
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
}

function findPhrase(tokens: readonly string[], phrase: string): number {
  const parts = phrase.split(' ')
  for (let index = 0; index + parts.length <= tokens.length; index += 1) {
    if (parts.every((part, offset) => tokens[index + offset] === part)) return index
  }
  return -1
}

const hasAny = (tokens: readonly string[], phrases: readonly string[]) => phrases.some((phrase) => findPhrase(tokens, phrase) >= 0)

/**
 * Classifies a transcript as a yes (`allow`) or no (`deny`) to a pending confirmation. Mixed or
 * unrelated answers ("yes no", "what time is it") are `unclear`, so the caller can ask again.
 */
export function classifyVoiceDecision(transcript: string): VoiceDecision {
  const tokens = words(transcript)
  if (tokens.length === 0 || tokens.length > MAX_WORDS) return 'unclear'
  const negated = hasAny(tokens, NEGATIONS)
  const yes = hasAny(tokens, YES_PHRASES) || (!negated && hasAny(tokens, ACTION_PHRASES))
  const no = hasAny(tokens, NO_PHRASES)
  if (yes && !no) return 'allow'
  if (no && !yes) return 'deny'
  return 'unclear'
}

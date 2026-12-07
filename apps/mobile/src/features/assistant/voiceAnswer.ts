/** Reading a spoken yes/no answer to a phone confirmation ("Call Mom?" → "yeah, call her"). */

export type VoiceDecision = 'allow' | 'deny' | 'unclear'

/**
 * Words that say yes. An answer counts as a yes only if it is made entirely of these and the shared
 * filler words, so questions and corrections ("can you call Alex instead", "yes but wait") stay
 * unclear instead of approving the action.
 */
const YES_WORDS = new Set([
  'yes', 'yeah', 'yea', 'yep', 'yup', 'ya', 'sure', 'ok', 'okay', 'alright', 'all', 'right', 'confirm', 'confirmed',
  'allow', 'approve', 'approved', 'of', 'course', 'absolutely', 'definitely', 'correct', 'affirmative', 'sounds', 'good',
  'do', 'go', 'ahead', 'for', 'proceed', 'continue', 'thats', 's', 'perfect', 'great',
])
/** Words that make an answer a yes on their own (the rest only fill in around them). */
const YES_MARKERS = new Set([
  'yes', 'yeah', 'yea', 'yep', 'yup', 'ya', 'sure', 'ok', 'okay', 'alright', 'confirm', 'confirmed', 'allow', 'approve',
  'approved', 'absolutely', 'definitely', 'correct', 'affirmative', 'proceed', 'ahead', 'call', 'send', 'open', 'start',
  'perfect', 'great', 'right', 'course', 'good',
])
const NO_WORDS = new Set([
  'no', 'nope', 'nah', 'cancel', 'stop', 'deny', 'never', 'mind', 'nevermind', 'not', 'now', 'way', 'forget', 'abort',
  'negative', 'don', 't', 'dont', 'do', 'wait', 'hold', 'on',
])
const NO_MARKERS = new Set(['no', 'nope', 'nah', 'cancel', 'stop', 'deny', 'never', 'nevermind', 'not', 'forget', 'abort', 'negative', 'don', 'dont'])
/** Words that can surround either answer: the action, its object, and politeness. */
const FILLER_WORDS = new Set([
  'please', 'thanks', 'thank', 'you', 'pulpo', 'just', 'it', 'her', 'him', 'them', 'that', 'this', 'call', 'send', 'open',
  'start', 'the', 'a', 'go', 'do',
])
/** Longer utterances are probably not a plain answer. */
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

/**
 * Classifies a transcript as a yes (`allow`) or no (`deny`) to a pending confirmation. Mixed or
 * unrelated answers ("yes no", "what time is it") are `unclear`, so the caller can ask again.
 */
export function classifyVoiceDecision(transcript: string): VoiceDecision {
  const tokens = words(transcript)
  if (tokens.length === 0 || tokens.length > MAX_WORDS) return 'unclear'
  const only = (allowed: ReadonlySet<string>) => tokens.every((token) => allowed.has(token) || FILLER_WORDS.has(token))
  const saysNo = tokens.some((token) => NO_MARKERS.has(token))
  const saysYes = tokens.some((token) => YES_MARKERS.has(token)) || /\b(do it|go for it|please do)\b/.test(tokens.join(' '))
  if (saysNo && only(NO_WORDS)) return 'deny'
  if (saysYes && !saysNo && only(YES_WORDS)) return 'allow'
  return 'unclear'
}

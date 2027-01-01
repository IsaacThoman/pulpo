import type { ResponseStatus, ToolUsageLimitFailure } from '@pulpo/contracts'

/**
 * Plan limit errors in the app's own words. The server's messages can mention balances and dollar
 * amounts, which the native apps show only where features/credits allows.
 */
const USAGE_LIMIT_MESSAGE = 'You’ve reached your plan’s usage limit. See Settings › Usage for when it resets.'
const DAILY_LIMIT_MESSAGE = 'You’ve reached today’s usage limit. It resets at midnight UTC.'

const USAGE_LIMIT_CODES = new Set(['insufficient_balance', 'daily_spend_limit_reached'])

/** Whether a failed send was refused for a plan's usage limit (HTTP 402), so the turn can stay in the chat. */
export function isUsageLimitRejection(error: unknown): error is Error & { status: number; code: string } {
  if (!(error instanceof Error) || !('status' in error) || !('code' in error)) return false
  return error.status === 402 && typeof error.code === 'string' && USAGE_LIMIT_CODES.has(error.code)
}

/** Whether a response's error is one of the app's plan limit messages, which link to Settings › Usage. */
export function isUsageLimitMessage(message: string | undefined): boolean {
  return message === USAGE_LIMIT_MESSAGE || message === DAILY_LIMIT_MESSAGE
}

/** Whether a stored error is the out-of-usage one (`insufficient_balance`), which credits can lift. */
export function isOutOfUsageMessage(message: string | undefined): boolean {
  return message === USAGE_LIMIT_MESSAGE
}

/**
 * A plan limit error shown beside a View Usage button, which makes "See Settings › Usage" redundant.
 * Where the app shows credits, running out means both the plan's usage and the balance are spent.
 */
export function usageLimitNoticeText(message: string, credits = false): string {
  if (message !== USAGE_LIMIT_MESSAGE) return message
  return credits ? 'You’ve run out of usage and credits.' : 'You’ve reached your plan’s usage limit.'
}

export function nativeUsageErrorMessage(code: string | undefined, message: string): string {
  if (code === 'daily_spend_limit_reached' || /daily usage limit/i.test(message)) return DAILY_LIMIT_MESSAGE
  if (code === 'insufficient_balance' || /insufficient balance/i.test(message)) return USAGE_LIMIT_MESSAGE
  return message
}

/**
 * Low-balance / daily-limit warning shown below a response when a tool (such as image generation)
 * couldn't run. Mentions credits only where the app shows them (`credits === true`).
 */
export function toolUsageLimitNoticeText(failure: ToolUsageLimitFailure, credits = false): string {
  const isImage = failure.tool === 'generate_image'
  if (failure.code === 'daily_spend_limit_reached') {
    return isImage
      ? 'You’ve reached today’s usage limit, so the image couldn’t be generated. It resets at midnight UTC.'
      : 'You’ve reached today’s usage limit, so a tool call couldn’t run. It resets at midnight UTC.'
  }
  if (credits) {
    return isImage
      ? 'Not enough usage or credits to generate an image.'
      : 'Not enough usage or credits to complete a tool call.'
  }
  return isImage
    ? 'Not enough usage remaining to generate an image.'
    : 'Not enough usage remaining to complete a tool call.'
}

function storedErrorMessage(error: unknown): string | undefined {
  if (typeof error === 'string') return nativeUsageErrorMessage(undefined, error.trim()) || undefined
  if (!error || typeof error !== 'object') return undefined
  const { message, code } = error as { message?: unknown; code?: unknown }
  return nativeUsageErrorMessage(
    typeof code === 'string' ? code : undefined,
    typeof message === 'string' ? message.trim() : '',
  ) || undefined
}

/** Failed responses always need a visible notice and a retry action, even before the first token. */
export function responseErrorMessage(error: unknown, status?: ResponseStatus, storedError?: unknown): string | undefined {
  // A retried or cancelled attempt can retain the worker's last error.
  if (status && status !== 'failed' && status !== 'incomplete') return undefined
  return storedErrorMessage(error) ?? (status === 'failed'
    ? storedErrorMessage(storedError) ?? 'The response couldn’t be generated.'
    : undefined)
}

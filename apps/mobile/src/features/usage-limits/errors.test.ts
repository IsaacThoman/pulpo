import { describe, expect, it } from 'vitest'
import { isOutOfUsageMessage, isUsageLimitMessage, isUsageLimitRejection, nativeUsageErrorMessage, responseErrorMessage, toolUsageLimitNoticeText, usageLimitNoticeText } from './errors'

describe('plan limit errors', () => {
  it('never shows balances or dollar amounts', () => {
    expect(nativeUsageErrorMessage('insufficient_balance', 'Insufficient balance for the request')).toMatch(/plan’s usage limit/)
    const daily = nativeUsageErrorMessage('daily_spend_limit_reached', 'You’ve reached your daily usage limit of $5.00 for usage tier 1.')
    expect(daily).toMatch(/today’s usage limit/)
    expect(daily).not.toMatch(/\$|tier/)
  })

  it('rewords stored response errors, with or without a code', () => {
    expect(responseErrorMessage({ message: 'Insufficient balance for metered usage' })).toMatch(/plan’s usage limit/)
    expect(responseErrorMessage({ message: 'Upstream failed', code: 'upstream_error' })).toBe('Upstream failed')
    expect(responseErrorMessage(null)).toBeUndefined()
  })

  it('recognizes a send refused for a plan limit and the messages that link to Usage', () => {
    const rejection = (status: number, code: string) => Object.assign(new Error('Insufficient balance'), { status, code })
    expect(isUsageLimitRejection(rejection(402, 'insufficient_balance'))).toBe(true)
    expect(isUsageLimitRejection(rejection(402, 'daily_spend_limit_reached'))).toBe(true)
    expect(isUsageLimitRejection(rejection(500, 'insufficient_balance'))).toBe(false)
    expect(isUsageLimitRejection(rejection(402, 'payment_required'))).toBe(false)
    expect(isUsageLimitRejection(new Error('offline'))).toBe(false)
    expect(isUsageLimitMessage(nativeUsageErrorMessage('insufficient_balance', 'x'))).toBe(true)
    expect(isUsageLimitMessage(nativeUsageErrorMessage('daily_spend_limit_reached', 'x'))).toBe(true)
    expect(isUsageLimitMessage('Upstream failed')).toBe(false)
    expect(usageLimitNoticeText(nativeUsageErrorMessage('insufficient_balance', 'x'))).toBe('You’ve reached your plan’s usage limit.')
    expect(usageLimitNoticeText(nativeUsageErrorMessage('daily_spend_limit_reached', 'x'))).toMatch(/midnight UTC/)
  })

  it('mentions credits only where the app shows them, and only for running out', () => {
    const outOfUsage = nativeUsageErrorMessage('insufficient_balance', 'x')
    const daily = nativeUsageErrorMessage('daily_spend_limit_reached', 'x')
    expect(usageLimitNoticeText(outOfUsage, true)).toBe('You’ve run out of usage and credits.')
    expect(usageLimitNoticeText(daily, true)).toBe(daily)
    expect(isOutOfUsageMessage(outOfUsage)).toBe(true)
    expect(isOutOfUsageMessage(daily)).toBe(false)
  })

  it('formats tool usage-limit warnings without mentioning credits unless allowed', () => {
    const imgLow = toolUsageLimitNoticeText({ tool: 'generate_image', code: 'insufficient_balance' }, false)
    expect(imgLow).toBe('Not enough usage remaining to generate an image.')
    expect(imgLow).not.toMatch(/credit|balance|\$/i)

    const imgLowCredits = toolUsageLimitNoticeText({ tool: 'generate_image', code: 'insufficient_balance' }, true)
    expect(imgLowCredits).toBe('Not enough usage or credits to generate an image.')

    const toolLow = toolUsageLimitNoticeText({ tool: 'web_search', code: 'insufficient_balance' }, false)
    expect(toolLow).toBe('Not enough usage remaining to complete a tool call.')
    expect(toolLow).not.toMatch(/credit|balance|\$/i)

    const toolLowCredits = toolUsageLimitNoticeText({ tool: 'web_search', code: 'insufficient_balance' }, true)
    expect(toolLowCredits).toBe('Not enough usage or credits to complete a tool call.')

    expect(toolUsageLimitNoticeText({ tool: 'generate_image', code: 'daily_spend_limit_reached' }, true)).toMatch(/midnight UTC/)
    expect(toolUsageLimitNoticeText({ tool: 'web_search', code: 'daily_spend_limit_reached' }, false)).toMatch(/midnight UTC/)
  })
})

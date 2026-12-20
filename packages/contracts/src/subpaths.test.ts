import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import * as constants from './constants.js'
import * as presetIcons from './preset-icons.js'
import * as runtime from './runtime.js'
import * as root from './index.js'
import { isValidTimeZone } from './time-zone.js'
import { analyticsRangeQuerySchema, imageTokenPricesSchema, AZURE_MAI_IMAGE_PRESET, timeZoneSchema } from './index.js'

const srcDir = path.dirname(fileURLToPath(import.meta.url))

describe('Zod-free leaf subpaths and tree-shaking invariants', () => {
  it('keeps index.ts and leaf modules free of Zod imports and top-level z.* calls', () => {
    const zodFreeFiles = [
      'index.ts',
      'constants.ts',
      'runtime.ts',
      'preset-icons.ts',
      'color-theme-constants.ts',
      'files-runtime.ts',
      'phone-runtime.ts',
      'web-sources-runtime.ts',
      'client-headers.ts',
      'time-zone.ts',
      'iso-date.ts',
    ]
    for (const file of zodFreeFiles) {
      const source = fs.readFileSync(path.join(srcDir, file), 'utf8')
      expect(source, `${file} should not import zod`).not.toMatch(/from\s+['"]zod['"]/)
      expect(source, `${file} should not invoke z.*`).not.toMatch(/\bz\.(?:object|string|number|boolean|enum|array|union|literal|record|uuid|iso)\b/)
    }
  })

  it('re-exports the same bindings from subpaths and root entrypoint', () => {
    expect(constants.DEFAULT_COLOR_THEME_ID).toBe(root.DEFAULT_COLOR_THEME_ID)
    expect(constants.DEFAULT_MAX_INLINE_IMAGES).toBe(root.DEFAULT_MAX_INLINE_IMAGES)
    expect(constants.DEFAULT_MAX_ATTACHMENT_BYTES).toBe(root.DEFAULT_MAX_ATTACHMENT_BYTES)
    expect(constants.DEFAULT_USAGE_VISIBILITY).toBe(root.DEFAULT_USAGE_VISIBILITY)
    expect(constants.DEFAULT_MODEL_WARNING_DISMISS_DAYS).toBe(root.DEFAULT_MODEL_WARNING_DISMISS_DAYS)
    expect(constants.UNKNOWN_MODEL_ID).toBe(root.UNKNOWN_MODEL_ID)
    expect(constants.DEFAULT_AGENT_COST_LIMIT_MICROS).toBe(root.DEFAULT_AGENT_COST_LIMIT_MICROS)
    expect(constants.DEFAULT_TRASH_COLOR).toBe(root.DEFAULT_TRASH_COLOR)
    expect(constants.INSTANCE_COLOR_THEME_PREFIX).toBe(root.INSTANCE_COLOR_THEME_PREFIX)
    expect(constants.MAX_SIGNED_IN_ACCOUNTS).toBe(root.MAX_SIGNED_IN_ACCOUNTS)
    expect(constants.FILE_SCOPE_ROOT).toBe(root.FILE_SCOPE_ROOT)
    expect(constants.unsafeThemeCssReason).toBe(root.unsafeThemeCssReason)

    expect(presetIcons.CHAT_PRESET_ICON_NAMES).toBe(root.CHAT_PRESET_ICON_NAMES)
    expect(presetIcons.isChatPresetIcon).toBe(root.isChatPresetIcon)
    expect(presetIcons.isLucideIconName).toBe(root.isLucideIconName)

    expect(runtime.applyResponseEventToSnapshot).toBe(root.applyResponseEventToSnapshot)
    expect(runtime.applyResponseEventsToSnapshot).toBe(root.applyResponseEventsToSnapshot)
    expect(runtime.mergeResponseSnapshots).toBe(root.mergeResponseSnapshots)
    expect(runtime.findCostLimitItems).toBe(root.findCostLimitItems)
    expect(runtime.truncateChatTitle).toBe(root.truncateChatTitle)
    expect(runtime.agentCostLimitMicros).toBe(root.agentCostLimitMicros)
    expect(runtime.fileReferenceIds).toBe(root.fileReferenceIds)
    expect(runtime.splitFileReferences).toBe(root.splitFileReferences)
    expect(runtime.findFilesPermissionItems).toBe(root.findFilesPermissionItems)
    expect(runtime.findPhoneConfirmationItems).toBe(root.findPhoneConfirmationItems)
    expect(runtime.responseWebSources).toBe(root.responseWebSources)
  })

  it('matches imageTokenPricesSchema defaults in AZURE_MAI_IMAGE_PRESET without top-level parse', () => {
    expect(AZURE_MAI_IMAGE_PRESET.tokenPrices).toEqual(imageTokenPricesSchema.parse({}))
  })

  it('validates agentCostLimitMicros boundaries without Zod', () => {
    expect(runtime.agentCostLimitMicros({})).toBe(constants.DEFAULT_AGENT_COST_LIMIT_MICROS)
    expect(runtime.agentCostLimitMicros({ agentCostLimitMicros: constants.AGENT_COST_LIMIT_MIN_MICROS })).toBe(constants.AGENT_COST_LIMIT_MIN_MICROS)
    expect(runtime.agentCostLimitMicros({ agentCostLimitMicros: constants.AGENT_COST_LIMIT_MAX_MICROS })).toBe(constants.AGENT_COST_LIMIT_MAX_MICROS)
    expect(runtime.agentCostLimitMicros({ agentCostLimitMicros: constants.AGENT_COST_LIMIT_MIN_MICROS - 1 })).toBeUndefined()
    expect(runtime.agentCostLimitMicros({ agentCostLimitMicros: constants.AGENT_COST_LIMIT_MAX_MICROS + 1 })).toBeUndefined()
    expect(runtime.agentCostLimitMicros({ agentCostLimitMicros: 10_000.5 })).toBeUndefined()
    expect(runtime.agentCostLimitMicros({ agentCostLimitMicros: Number.NaN })).toBeUndefined()
    expect(runtime.agentCostLimitMicros({ agentCostLimitMicros: '1000000' })).toBeUndefined()
    expect(runtime.agentCostLimitMicros({ agentCostLimitMicros: null })).toBeUndefined()
    expect(runtime.agentCostLimitMicros({ agentCostLimitEnabled: false, agentCostLimitMicros: 50_000 })).toBeUndefined()
  })

  it('parses client platform header consistently across edge cases', () => {
    expect(runtime.parseClientPlatformHeader('ios/1.2.3/extra')).toEqual({ platform: 'ios', version: '1.2.3' })
    expect(runtime.parseClientPlatformHeader('  CLI/0.5.0+build1 ')).toEqual({ platform: 'cli', version: '0.5.0+build1' })
    expect(runtime.parseClientPlatformHeader('unknown/1.0')).toBeNull()
    expect(runtime.parseClientPlatformHeader('api/1.0')).toBeNull()
  })

  it('shares the time zone cache without allowing offsets to bypass timeZoneSchema', () => {
    expect(isValidTimeZone('America/New_York')).toBe(true)
    expect(analyticsRangeQuerySchema.safeParse({ timeZone: '+04:00' }).success).toBe(true)
    expect(timeZoneSchema.safeParse('+04:00').success).toBe(false)
    expect(timeZoneSchema.safeParse('America/New_York').success).toBe(true)
  })
})

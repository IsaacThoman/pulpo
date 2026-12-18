import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { DEFAULT_SHEET_PAGE_LIMIT, MAX_PAGE_LIMIT } from './formats.js'

export interface ConverterConfig {
  host: string
  port: number
  /** When set, requests must send `Authorization: Bearer <token>`. */
  token: string | null
  sofficePath: string
  workRoot: string
  maxInputBytes: number
  maxOutputBytes: number
  timeoutMs: number
  concurrency: number
  maxQueued: number
  /** PDFs of spreadsheets stop after this many pages unless a request asks for another limit. */
  sheetPageLimit: number
  memoryLimitMb?: number
}

function positiveInteger(environment: NodeJS.ProcessEnv, name: string, fallback: number, max = Number.MAX_SAFE_INTEGER): number {
  const raw = environment[name]?.trim()
  if (!raw) return fallback
  const value = Number(raw)
  if (!Number.isInteger(value) || value <= 0 || value > max) throw new Error(`${name} must be a whole number from 1 to ${max}`)
  return value
}

/**
 * The LibreOffice executable: `OFFICE_CONVERTER_SOFFICE`, else the first `soffice` on PATH,
 * else the usual macOS install locations (so the dev script works out of the box), else `soffice`.
 */
export function findSoffice(environment: NodeJS.ProcessEnv = process.env): string {
  const configured = environment.OFFICE_CONVERTER_SOFFICE?.trim()
  if (configured) return configured
  for (const directory of (environment.PATH ?? '').split(delimiter).filter(Boolean)) {
    const candidate = join(directory, 'soffice')
    if (existsSync(candidate)) return candidate
  }
  for (const candidate of ['/opt/homebrew/bin/soffice', '/Applications/LibreOffice.app/Contents/MacOS/soffice', '/usr/bin/soffice']) {
    if (existsSync(candidate)) return candidate
  }
  return 'soffice'
}

export function parseConfig(environment: NodeJS.ProcessEnv): ConverterConfig {
  const token = environment.OFFICE_CONVERTER_TOKEN?.trim() || null
  if (token && !/^[!-~]{32,}$/.test(token)) throw new Error('OFFICE_CONVERTER_TOKEN must be at least 32 printable characters without spaces')
  // Deployments on a shared network set this so a missing token stops the service instead of opening it.
  if (!token && environment.OFFICE_CONVERTER_REQUIRE_TOKEN?.trim() === 'true') throw new Error('OFFICE_CONVERTER_TOKEN is required')
  const memoryLimitMb = environment.OFFICE_CONVERTER_MEMORY_LIMIT_MB?.trim() ? positiveInteger(environment, 'OFFICE_CONVERTER_MEMORY_LIMIT_MB', 0) : undefined
  return {
    host: environment.HOST?.trim() || '0.0.0.0',
    port: positiveInteger(environment, 'PORT', 8790, 65_535),
    token,
    sofficePath: findSoffice(environment),
    workRoot: environment.OFFICE_CONVERTER_WORK_DIR?.trim() || join(tmpdir(), 'pulpo-office-converter'),
    maxInputBytes: positiveInteger(environment, 'OFFICE_CONVERTER_MAX_INPUT_MB', 100, 1024) * 1024 * 1024,
    maxOutputBytes: positiveInteger(environment, 'OFFICE_CONVERTER_MAX_OUTPUT_MB', 100, 1024) * 1024 * 1024,
    timeoutMs: positiveInteger(environment, 'OFFICE_CONVERTER_TIMEOUT_SECONDS', 60, 3_600) * 1000,
    concurrency: positiveInteger(environment, 'OFFICE_CONVERTER_CONCURRENCY', 3, 64),
    maxQueued: positiveInteger(environment, 'OFFICE_CONVERTER_MAX_QUEUED', 8, 1_000),
    sheetPageLimit: positiveInteger(environment, 'OFFICE_CONVERTER_SHEET_PAGE_LIMIT', DEFAULT_SHEET_PAGE_LIMIT, MAX_PAGE_LIMIT),
    ...(memoryLimitMb ? { memoryLimitMb } : {}),
  }
}

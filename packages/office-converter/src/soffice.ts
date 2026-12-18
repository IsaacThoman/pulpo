import { spawn } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { looksEncrypted } from './encryption.js'
import { filterOptions, planConversion, UnsupportedConversionError, type ConversionOptions, type ConversionPlan, type TargetFormat } from './formats.js'
import { metafileDrawing, metafileSize, rasterSize } from './metafile.js'
import { pdfPageCount } from './pdf.js'
import { repairPptx } from './repair.js'
import { missingLocks, seedProfile } from './profile.js'

/**
 * Runs LibreOffice for one conversion at a time per process tree. Ported from
 * `packages/office-converter/src/soffice.ts` on `feat-office-suite`; page limits, page images and
 * metafile rasterization are new.
 */

export type ConversionErrorCode = 'unsupported_conversion' | 'unexpected_content' | 'encrypted' | 'conversion_failed' | 'timeout' | 'output_too_large' | 'aborted'

export class ConversionError extends Error {
  constructor(readonly code: ConversionErrorCode, message: string) {
    super(message)
  }
}

export interface SofficeOptions {
  /** The `soffice` executable. */
  sofficePath: string
  /** A private directory (tmpfs in the container) holding the template profile and job directories. */
  workRoot: string
  timeoutMs: number
  maxOutputBytes: number
  /** Linux only: the address-space limit (`ulimit -v`) for each LibreOffice process tree. */
  memoryLimitMb?: number
  /** Default page limit for spreadsheet PDFs. */
  sheetPageLimit?: number
}

export interface ConversionJob extends ConversionOptions {
  input: Uint8Array
  from: string
  to: TargetFormat
  signal?: AbortSignal
}

export interface ConversionResult {
  bytes: Uint8Array
  /** PDFs: how many pages they hold. */
  pageCount?: number
  /** PDFs cut short by their page limit (the document may have more pages). */
  truncated?: boolean
}

interface RunResult {
  exitCode: number | null
  output: string
  timedOut: boolean
  aborted: boolean
}

/** Logs only need the end of LibreOffice's chatter. */
const MAX_LOG_BYTES = 16 * 1024

export const BASE_ARGUMENTS = ['--headless', '--invisible', '--nocrashreport', '--nodefault', '--nofirststartwizard', '--nolockcheck', '--nologo', '--norestore']

function profileUrl(directory: string): string {
  return `-env:UserInstallation=${pathToFileURL(directory).href}`
}

/**
 * LibreOffice inherits nothing from the service: no credentials, no proxy variables, and a home
 * and temporary directory inside the job, which is deleted afterwards.
 */
export function jobEnvironment(directory: string): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
    HOME: directory,
    TMPDIR: join(directory, 'tmp'),
    LANG: 'C.UTF-8',
    SAL_USE_VCLPLUGIN: 'svp',
  }
}

/** Kills the whole process group: soffice starts soffice.bin and helpers that outlive their parent. */
function killGroup(pid: number | undefined): void {
  if (!pid) return
  try {
    process.kill(-pid, 'SIGKILL')
  } catch {
    // Already gone.
  }
}

/**
 * Runs one LibreOffice process tree in its own process group. On timeout or abort the whole
 * group is killed, and it is killed again after a normal exit so no helper outlives the job.
 * On Linux the tree also gets an address-space, file-size and core-dump limit.
 */
export function runSoffice(options: Pick<SofficeOptions, 'sofficePath' | 'timeoutMs' | 'memoryLimitMb'> & { maxFileBytes?: number }, directory: string, args: string[], signal?: AbortSignal): Promise<RunResult> {
  const limited = options.memoryLimitMb && process.platform === 'linux'
  const command = limited ? '/bin/sh' : options.sofficePath
  // Address space in KiB; file size in 512-byte blocks, so a hostile file cannot fill the tmpfs
  // (and the container's memory with it) before the output size is checked.
  const fileBlocks = Math.ceil((options.maxFileBytes ?? 1024 * 1024 * 1024) / 512)
  const commandArgs = limited
    ? ['-c', 'ulimit -c 0 && ulimit -v "$0" && ulimit -f "$1" && shift && exec "$@"', String(options.memoryLimitMb! * 1024), String(fileBlocks), options.sofficePath, ...args]
    : args
  return new Promise((resolve, reject) => {
    let output = ''
    let timedOut = false
    let aborted = false
    const child = spawn(command, commandArgs, { cwd: directory, env: jobEnvironment(directory), detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
    const collect = (chunk: Buffer) => { output = (output + chunk.toString('utf8')).slice(-MAX_LOG_BYTES) }
    child.stdout.on('data', collect)
    child.stderr.on('data', collect)
    const timer = setTimeout(() => { timedOut = true; killGroup(child.pid) }, options.timeoutMs)
    const onAbort = () => { aborted = true; killGroup(child.pid) }
    signal?.addEventListener('abort', onAbort, { once: true })
    if (signal?.aborted) onAbort()
    child.once('error', (error) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      reject(error)
    })
    child.once('close', (exitCode) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      killGroup(child.pid)
      resolve({ exitCode, output, timedOut, aborted })
    })
  })
}

/** `LibreOffice 26.8.2.2 <hash>` → `26.8.2.2`, or null if it cannot be read. */
export async function sofficeVersion(options: Pick<SofficeOptions, 'sofficePath' | 'workRoot'>): Promise<string | null> {
  const directory = join(options.workRoot, 'version-probe')
  await mkdir(join(directory, 'tmp'), { recursive: true, mode: 0o700 })
  try {
    const result = await runSoffice({ sofficePath: options.sofficePath, timeoutMs: 30_000 }, directory, ['--version'])
    return /LibreOffice\s+(\d+(?:\.\d+)+)/.exec(result.output)?.[1] ?? null
  } catch {
    return null
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

/**
 * Starts LibreOffice once with the locked settings so it builds a complete profile. Each job
 * copies it, which saves the first-start work and keeps jobs from sharing any state.
 */
export async function prepareTemplateProfile(options: SofficeOptions): Promise<string> {
  await mkdir(options.workRoot, { recursive: true, mode: 0o700 })
  const directory = join(options.workRoot, 'profile-template')
  const scratch = join(options.workRoot, 'profile-init')
  await rm(directory, { recursive: true, force: true })
  await seedProfile(directory)
  await mkdir(join(scratch, 'tmp'), { recursive: true, mode: 0o700 })
  try {
    const result = await runSoffice({ ...options, timeoutMs: Math.max(options.timeoutMs, 120_000) }, scratch, [profileUrl(directory), ...BASE_ARGUMENTS, '--terminate_after_init'])
    if (result.timedOut || result.exitCode !== 0) throw new Error(`LibreOffice could not start (exit ${result.exitCode}): ${result.output.trim().slice(-2_000)}`)
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
  // LibreOffice rewrites the file on exit; the locks must have survived it.
  const dropped = missingLocks(await readFile(join(directory, 'user', 'registrymodifications.xcu'), 'utf8'))
  if (dropped.length) throw new Error(`LibreOffice dropped the locked settings ${dropped.join(', ')}`)
  return directory
}

async function outputFile(path: string, maxBytes: number): Promise<Uint8Array | null> {
  const info = await stat(path).catch(() => null)
  if (!info?.isFile()) return null
  if (info.size > maxBytes) throw new ConversionError('output_too_large', 'The converted file is too large')
  return readFile(path)
}

/** What LibreOffice is given: the upload itself, or for metafiles our drawing around it. */
interface PreparedInput {
  bytes: Uint8Array
  extension: string
  importFilter: string
  exportFilter: string
}

function prepareInput(plan: ConversionPlan, job: ConversionJob): PreparedInput {
  if (plan.family === 'graphic') {
    const signature = plan.signature as 'emf' | 'wmf'
    const size = metafileSize(job.input, signature)
    if (!size) throw new ConversionError('unexpected_content', `This .${job.from} picture has no usable size`)
    const pixels = rasterSize(size, job.maxPixels)
    return {
      bytes: metafileDrawing(job.input, signature, size),
      extension: 'odg',
      importFilter: 'draw8',
      exportFilter: `${plan.exportFilter}:${filterOptions({
        PixelWidth: { type: 'long', value: pixels.width },
        PixelHeight: { type: 'long', value: pixels.height },
        Translucent: { type: 'long', value: 1 },
      })}`,
    }
  }
  const exportFilter = plan.pageLimit ? `${plan.exportFilter}:${filterOptions({ PageRange: { type: 'string', value: `1-${plan.pageLimit}` } })}` : plan.exportFilter
  return { bytes: job.input, extension: job.from, importFilter: plan.importFilter, exportFilter }
}

/** Converts one document in a fresh job directory with its own copy of the profile. */
export async function convertWithSoffice(options: SofficeOptions, templateProfile: string, job: ConversionJob): Promise<ConversionResult> {
  let plan: ConversionPlan
  try {
    plan = planConversion(job.from, job.to, job.input, { maxPages: job.maxPages, maxPixels: job.maxPixels, sheetPageLimit: options.sheetPageLimit })
  } catch (error) {
    if (error instanceof UnsupportedConversionError) throw new ConversionError(error.code, error.message)
    throw error
  }
  const prepared = prepareInput(plan, job)
  const directory = await mkdtemp(join(options.workRoot, 'job-'))
  try {
    const profile = join(directory, 'profile')
    await Promise.all([
      cp(templateProfile, profile, { recursive: true }),
      mkdir(join(directory, 'out'), { mode: 0o700 }),
      mkdir(join(directory, 'tmp'), { mode: 0o700 }),
    ])
    // A fixed name: the user's file name never reaches the command line or the file system.
    const input = join(directory, `input.${prepared.extension}`)
    await writeFile(input, prepared.bytes, { mode: 0o600 })
    // Generous: LibreOffice spools uncompressed parts to temporary files while it writes a package,
    // and the output's own limit is checked afterwards.
    const result = await runSoffice({ ...options, maxFileBytes: Math.max(options.maxOutputBytes * 4, 512 * 1024 * 1024) }, directory, [
      profileUrl(profile), ...BASE_ARGUMENTS,
      `--infilter=${prepared.importFilter}`, '--convert-to', prepared.exportFilter, '--outdir', join(directory, 'out'), input,
    ], job.signal)
    if (result.aborted) throw new ConversionError('aborted', 'The conversion was cancelled')
    if (result.timedOut) throw new ConversionError('timeout', 'The conversion took too long')
    const converted = await outputFile(join(directory, 'out', `input.${plan.outputExtension}`), options.maxOutputBytes)
    if (converted?.byteLength) {
      // LibreOffice's PowerPoint files can hold masters PowerPoint would ask to repair.
      if (plan.outputExtension === 'pptx') return { bytes: repairPptx(converted) }
      if (plan.outputExtension !== 'pdf') return { bytes: converted }
      const pageCount = pdfPageCount(converted) ?? undefined
      // A PDF that reached its page limit may have been cut short; one that holds exactly the
      // limit is reported too, which is still true ("only the first N pages").
      const truncated = Boolean(plan.pageLimit && pageCount !== undefined && pageCount >= plan.pageLimit)
      return { bytes: converted, ...pageCount !== undefined ? { pageCount } : {}, ...truncated ? { truncated } : {} }
    }
    if (looksEncrypted(job.input)) throw new ConversionError('encrypted', 'This file is password-protected')
    throw new ConversionError('conversion_failed', 'This file could not be converted; it may be damaged')
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

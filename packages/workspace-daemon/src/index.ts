import { StagedFiles } from './staged-files.js'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { spawn, type ChildProcess } from 'node:child_process'
import { createWriteStream } from 'node:fs'
import { chmod, link, lstat, mkdir, open, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { constants } from 'node:fs'
import { dirname, isAbsolute, join, resolve, relative } from 'node:path'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { StringDecoder } from 'node:string_decoder'
import { readTextFile, resolveReadableVmPath } from './read.js'
import { saveLargeOutput } from './saved-output.js'
import { WorkspaceDesktop } from './desktop.js'
import { desktopRoute } from './desktop-routes.js'

const port = Number(process.env.PORT ?? 8787)
const token = process.env.PULPO_WORKSPACE_TOKEN
const root = resolve(process.env.PULPO_WORKSPACE_ROOT ?? '/workspace')
const maxBody = Number(process.env.PULPO_WORKSPACE_MAX_BODY ?? 20 * 1024 * 1024)
const maxImageBytes = Number(process.env.PULPO_WORKSPACE_MAX_IMAGE_BYTES ?? 20 * 1024 * 1024)
const maxExportBytes = Number(process.env.PULPO_WORKSPACE_MAX_EXPORT_BYTES ?? 25 * 1024 * 1024)
const maxFileBytes = Number(process.env.PULPO_WORKSPACE_MAX_FILE_BYTES ?? 1_000 * 1024 * 1024)
const maxCommandOutputBytes = 10_000_000
const maxCompletedOperationsCache = 16
const savedOutputRoot = resolve(process.env.PULPO_WORKSPACE_TOOL_OUTPUT_DIR ?? '/tmp/pulpo-tool-output')
const relaySocket = resolve(process.env.PULPO_RELAY_SOCKET ?? '/tmp/pulpo-relay.sock')
const relayTimeoutMs = Number(process.env.PULPO_RELAY_TIMEOUT_MS ?? 900_000)
const relayHandshakeMs = Number(process.env.PULPO_RELAY_HANDSHAKE_MS ?? 5_000)
const maxRelayBody = 1024 * 1024
const maxPollWaitMs = 25_000
const outputPollIntervalMs = 250
const relayUnavailable = 'pulpo files only works while the bash command that started it is running'
const bodyTooLarge = 'Request body is too large'
if (!token || token.length < 32) throw new Error('PULPO_WORKSPACE_TOKEN must contain at least 32 characters')

type Operation = { id: string; status: 'running' | 'completed' | 'failed' | 'cancelled'; output: string; exitCode: number | null; error?: string; details?: Record<string, unknown>; startedAt: string; completedAt?: string }
const stagedFiles = new StagedFiles()
const operations = new Map<string, Operation>()
const completedOperationsCache = new Set<string>()
const children = new Map<string, ChildProcess>()
const journalRoot = resolve(root, '.pulpo', 'operations')
/** The workspace's screen; images without one lack the version file, and nothing about it starts until it is asked for. */
const desktop = new WorkspaceDesktop({
  command: process.env.PULPO_DESKTOP_COMMAND ?? '/usr/local/bin/pulpo-desktop',
  versionFile: process.env.PULPO_DESKTOP_VERSION_FILE ?? '/opt/pulpo/desktop/VERSION',
  imageDir: resolve(process.env.PULPO_DESKTOP_IMAGE_DIR ?? '/tmp/pulpo-desktop-pictures'),
})
/** Running app operations, so a cancel can stop what the helper is doing for them. */
const desktopCancels = new Map<string, AbortController>()

/** CLI requests held open on the relay socket until Pulpo answers. Never journaled: they die with the process. */
type RelayRequest = { id: string; operationId: string; command: string; args: Record<string, unknown>; settle: (status: number, value: unknown) => boolean }
const relayRequests = new Map<string, RelayRequest>()
/**
 * Per running operation: output revisions let a long-poll return output its poller has not seen yet.
 * Only relay-aware servers long-poll, so `longPolled` tells whether anyone will answer `pulpo files`.
 */
type LiveOperation = { outputRevision: number; renderedRevision: number; servedRevision: number; longPolled: boolean; wake: Set<() => void>; textChunks?: string[] }
const live = new Map<string, LiveOperation>()

function pendingRelay(operationId: string): RelayRequest[] { return [...relayRequests.values()].filter((request) => request.operationId === operationId) }
function wake(operationId: string): void { for (const check of [...live.get(operationId)?.wake ?? []]) check() }

/** Materializes pending decoded stdout/stderr chunks onto `operation.output` only when read. */
function syncLiveOutput(operation: Operation): void {
  const state = live.get(operation.id)
  if (!state?.textChunks || state.outputRevision === state.renderedRevision) return
  const joined = state.textChunks.length <= 1 ? (state.textChunks[0] ?? '') : state.textChunks.join('')
  if (state.textChunks.length > 1) {
    state.textChunks.length = 0
    if (joined) state.textChunks.push(joined)
  }
  operation.output = joined
  state.renderedRevision = state.outputRevision
}

function rememberCompletedOperation(id: string): void {
  completedOperationsCache.delete(id)
  completedOperationsCache.add(id)
  while (completedOperationsCache.size > maxCompletedOperationsCache) {
    const oldest = completedOperationsCache.values().next().value
    if (oldest === undefined) break
    completedOperationsCache.delete(oldest)
    if (operations.get(oldest)?.status !== 'running') operations.delete(oldest)
  }
}

/** Held CLI requests fail once their bash command stops, and long-polls return at once. */
function stopped(operation: Operation): void {
  for (const request of pendingRelay(operation.id)) request.settle(409, { ok: false, error: relayUnavailable })
  wake(operation.id)
}

function operationView(operation: Operation) {
  syncLiveOutput(operation)
  const state = live.get(operation.id); if (state) state.servedRevision = state.outputRevision
  return { ...operation, relay: { version: 1, pending: pendingRelay(operation.id).map(({ id, command, args }) => ({ id, command, args })) } }
}

/** Waits until the operation stops, a relay request arrives, unseen output is 250 ms into this poll, or waitMs passes. */
function waitForChange(operation: Operation, waitMs: number, response: ServerResponse): Promise<void> {
  const state = live.get(operation.id)
  if (!state || operation.status !== 'running' || pendingRelay(operation.id).length || response.destroyed) return Promise.resolve()
  const startedAt = Date.now()
  return new Promise((done) => {
    let outputTimer: NodeJS.Timeout | undefined
    const finish = () => { clearTimeout(deadline); clearTimeout(outputTimer); state.wake.delete(check); response.off('close', finish); done() }
    const check = () => {
      if (operation.status !== 'running' || pendingRelay(operation.id).length) return finish()
      if (state.outputRevision !== state.servedRevision && !outputTimer) outputTimer = setTimeout(finish, Math.max(0, outputPollIntervalMs - (Date.now() - startedAt)))
    }
    const deadline = setTimeout(finish, waitMs)
    state.wake.add(check); response.once('close', finish)
    check()
  })
}

function journalPath(id: string): string { return resolve(journalRoot, `${createHash('sha256').update(id).digest('hex')}.json`) }
async function saveOperation(operation: Operation): Promise<void> { await mkdir(journalRoot, { recursive: true }); await writeFile(journalPath(operation.id), JSON.stringify(operation), 'utf8') }
async function findOperation(id: string): Promise<Operation | undefined> {
  const current = operations.get(id)
  if (current) {
    if (current.status !== 'running') rememberCompletedOperation(id)
    return current
  }
  try {
    const stored = JSON.parse(await readFile(journalPath(id), 'utf8')) as Operation
    if (stored.status === 'running') { stored.status = 'failed'; stored.error = 'Operation outcome is unknown after daemon restart'; stored.completedAt = new Date().toISOString(); await saveOperation(stored) }
    operations.set(id, stored)
    rememberCompletedOperation(id)
    return stored
  } catch { return undefined }
}

function isRecord(value: unknown): value is Record<string, unknown> { return Boolean(value) && typeof value === 'object' && !Array.isArray(value) }

function json(response: ServerResponse, status: number, value: unknown, extraHeaders?: Record<string, string>): void {
  response.writeHead(status, { 'content-type': 'application/json', ...extraHeaders })
  response.end(JSON.stringify(value))
}

function jsonOperation(response: ServerResponse, status: number, operation: Operation): void {
  json(response, status, operationView(operation), {
    'x-pulpo-operation-id': operation.id,
    'x-pulpo-operation-status': operation.status,
  })
}

async function body(request: IncomingMessage, limit = maxBody): Promise<Buffer> {
  const chunks: Buffer[] = []; let size = 0
  for await (const chunk of request) {
    const value = Buffer.from(chunk); size += value.length
    if (size > limit) throw new Error(bodyTooLarge)
    chunks.push(value)
  }
  return Buffer.concat(chunks)
}

async function writeRequestFile(request: IncomingMessage, target: string): Promise<void> {
  const expectedBytes = Number(request.headers['content-length'])
  if (!Number.isSafeInteger(expectedBytes) || expectedBytes < 0 || expectedBytes > maxFileBytes) {
    throw new Error('File size is missing or exceeds the workspace limit')
  }
  // Hidden and short: `pulpo files status` must not see it, and long target names must still fit NAME_MAX.
  const temporary = join(dirname(target), `.${randomBytes(6).toString('hex')}.pulpo-upload`)
  const checksum = request.headers['x-pulpo-file-checksum']
  const hash = createHash('sha256')
  let sizeBytes = 0
  const meter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      hash.update(chunk)
      sizeBytes += chunk.byteLength
      callback(sizeBytes <= expectedBytes ? null : new Error('Uploaded file size does not match'), chunk)
    },
    flush(callback) {
      callback(sizeBytes === expectedBytes ? null : new Error('Uploaded file size does not match'))
    },
  })
  await mkdir(dirname(target), { recursive: true })
  try {
    await pipeline(request, meter, createWriteStream(temporary, { flags: 'wx' }))
    const digest = hash.digest('base64url')
    if (checksum && checksum !== digest) throw new Error('Uploaded file checksum does not match')
    if (request.headers['if-none-match'] === '*') {
      try { await link(temporary, target) } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
        await rm(temporary, { force: true })
        return
      }
      await rm(temporary)
    } else await rename(temporary, target)
    await stagedFiles.record(target, digest)
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined)
    throw error
  }
}

function workspacePath(value: unknown): string {
  const path = resolve(root, String(value ?? '.'))
  if (path !== root && relative(root, path).startsWith('..')) throw new Error('Path escapes /workspace')
  return path
}

function vmPath(value: unknown): string {
  const requested = String(value ?? '')
  if (!isAbsolute(requested)) throw new Error('Path must be absolute')
  return resolve(requested)
}

async function exportPath(value: unknown): Promise<string> {
  const requested = workspacePath(value)
  const resolved = await realpath(requested)
  const fromRoot = relative(root, resolved)
  if (resolved !== root && (fromRoot.startsWith('..') || isAbsolute(fromRoot))) throw new Error('Path escapes /workspace')
  const metadata = await stat(resolved)
  if (!metadata.isFile()) throw new Error('Path must be a regular file')
  if (metadata.size > maxExportBytes) throw new Error(`File exceeds the ${maxExportBytes} byte limit`)
  return resolved
}

function killProcessGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  try { if (child.pid) process.kill(-child.pid, signal) } catch { /* process already exited */ }
}

async function execute(id: string, type: string, args: Record<string, unknown>): Promise<Operation> {
  const existing = await findOperation(id)
  if (existing) return existing
  const operation: Operation = { id, status: 'running', output: '', exitCode: null, startedAt: new Date().toISOString() }
  operations.set(id, operation); live.set(id, { outputRevision: 0, renderedRevision: 0, servedRevision: 0, longPolled: false, wake: new Set() })
  await saveOperation(operation)
  void finishOperation(operation, type, args)
  return operation
}

function runBoundedProcess(
  operation: Operation,
  file: string,
  spawnArgs: string[],
  options: { cwd: string; env?: NodeJS.ProcessEnv },
  timeoutMs: number,
): Promise<{ output: string; outputComplete: boolean }> {
  const id = operation.id
  return new Promise((resolveOutput, reject) => {
    const child = spawn(file, spawnArgs, { ...options, detached: true })
    children.set(id, child)
    const textChunks: string[] = []
    const state = live.get(id)
    if (state) state.textChunks = textChunks
    const stdoutDecoder = new StringDecoder('utf8')
    const stderrDecoder = new StringDecoder('utf8')
    let bytes = 0
    let outputComplete = true
    const collect = (decoder: StringDecoder) => (chunk: Buffer) => {
      if (bytes >= maxCommandOutputBytes) { outputComplete = false; return }
      bytes += chunk.length
      const piece = decoder.write(chunk)
      if (piece) textChunks.push(piece)
      if (state) state.outputRevision += 1
      wake(id)
    }
    child.stdout?.on('data', collect(stdoutDecoder))
    child.stderr?.on('data', collect(stderrDecoder))
    const timer = setTimeout(() => killProcessGroup(child, 'SIGKILL'), timeoutMs)
    child.once('error', (error) => {
      clearTimeout(timer)
      children.delete(id)
      if (state) state.textChunks = undefined
      reject(error)
    })
    child.once('close', (code, signal) => {
      clearTimeout(timer)
      children.delete(id)
      operation.exitCode = code
      const stdoutTail = stdoutDecoder.end()
      if (stdoutTail) textChunks.push(stdoutTail)
      const stderrTail = stderrDecoder.end()
      if (stderrTail) textChunks.push(stderrTail)
      const output = textChunks.length <= 1 ? (textChunks[0] ?? '') : textChunks.join('')
      if (state) {
        state.textChunks = undefined
        state.renderedRevision = state.outputRevision
      }
      if (signal && operation.status !== 'cancelled') reject(new Error(`Command terminated by ${signal}`))
      else resolveOutput({ output, outputComplete })
    })
  })
}

async function finishOperation(operation: Operation, type: string, args: Record<string, unknown>): Promise<void> {
  const id = operation.id
  let outputComplete = true
  try {
    if (type === 'bash') {
      const command = String(args.command ?? '')
      const timeoutMs = Math.min(Number(args.timeoutMs ?? 600_000), 3_600_000)
      const result = await runBoundedProcess(
        operation,
        '/bin/bash',
        ['-lc', command],
        { cwd: workspacePath(args.cwd), env: { ...process.env, HOME: '/home/agent', PULPO_OPERATION_ID: id, PULPO_RELAY_SOCKET: relaySocket } },
        timeoutMs,
      )
      operation.output = result.output
      outputComplete = result.outputComplete
    } else if (type === 'read') {
      const result = await readTextFile(await resolveReadableVmPath(root, args.path), args)
      operation.output = result.output
      operation.details = result.details
    }
    else if (type === 'write') {
      const path = workspacePath(args.path); await mkdir(dirname(path), { recursive: true }); await writeFile(path, String(args.content ?? ''), 'utf8'); operation.output = `Wrote ${relative(root, path)}`
    } else if (type === 'edit') {
      const path = workspacePath(args.path); const current = await readFile(path, 'utf8'); const oldText = String(args.oldText ?? '')
      if (!oldText || !current.includes(oldText)) throw new Error('Edit target was not found')
      const next = current.replace(oldText, String(args.newText ?? '')); await writeFile(path, next, 'utf8'); operation.output = `Edited ${relative(root, path)}`
    } else if (type === 'list') {
      const path = workspacePath(args.path); operation.output = (await readdir(path, { withFileTypes: true })).map((entry) => `${entry.isDirectory() ? 'd' : '-'} ${entry.name}`).join('\n')
    } else if (type === 'find' || type === 'grep') {
      const command = type === 'find'
        ? ['--files', '--glob', String(args.pattern ?? '*'), String(args.path ?? '.')]
        : ['--line-number', '--no-heading', '--', String(args.pattern ?? ''), String(args.path ?? '.')]
      const timeoutMs = Math.min(Number(args.timeoutMs ?? 600_000), 3_600_000)
      const result = await runBoundedProcess(operation, 'rg', command, { cwd: root }, timeoutMs)
      operation.output = result.output
      outputComplete = result.outputComplete
    } else if (type === 'stat') operation.output = JSON.stringify(await stat(workspacePath(args.path)))
    else if (type === 'app_list' || type === 'app_act') {
      const cancel = new AbortController(); desktopCancels.set(id, cancel)
      try {
        const done = type === 'app_list' ? await desktop.list(cancel.signal) : await desktop.act(args, cancel.signal)
        operation.output = done.output; operation.details = { result: done.result }
      } finally { desktopCancels.delete(id) }
    }
    else throw new Error(`Unknown operation type: ${type}`)
    if (['bash', 'list', 'find', 'grep'].includes(type)) {
      const saved = await saveLargeOutput(savedOutputRoot, id, operation.output, outputComplete)
      if (saved) operation.details = { ...operation.details, ...saved }
    }
    if (operation.status !== 'cancelled') operation.status = 'completed'
  } catch (error) {
    operation.status = operation.status === 'cancelled' ? 'cancelled' : 'failed'
    operation.error = error instanceof Error ? error.message : String(error)
  }
  operation.completedAt = new Date().toISOString()
  stopped(operation); live.delete(id)
  await saveOperation(operation)
  rememberCompletedOperation(id)
}

const server = createServer(async (request, response) => {
  try {
    if (request.url === '/healthz') return json(response, 200, { status: 'ok' })
    if (request.headers.authorization !== `Bearer ${token}`) return json(response, 401, { error: 'unauthorized' })
    const url = new URL(request.url ?? '/', 'http://workspace')
    if (request.method === 'POST' && url.pathname === '/v1/files/missing') {
      const input = JSON.parse((await body(request)).toString('utf8')) as { preserveExisting?: boolean; files?: Array<{ path: string; checksum: string | null; sizeBytes: number }> }
      if (!Array.isArray(input.files) || input.files.length > 500) throw new Error('Invalid staging inventory')
      const missing: string[] = []
      for (const file of input.files) {
        if (typeof file.path !== 'string' || !Number.isSafeInteger(file.sizeBytes) || file.sizeBytes < 0 || (file.checksum !== null && typeof file.checksum !== 'string')) throw new Error('Invalid staging file')
        if (input.preserveExisting === true) {
          try { await lstat(workspacePath(file.path)) } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
            missing.push(file.path)
          }
        } else if (!await stagedFiles.matches(workspacePath(file.path), file.checksum, file.sizeBytes)) missing.push(file.path)
      }
      return json(response, 200, { missing, preserveExisting: input.preserveExisting === true })
    }
    if (request.method === 'PUT' && url.pathname === '/v1/files') {
      const path = workspacePath(url.searchParams.get('path')); await writeRequestFile(request, path); return json(response, 201, { path })
    }
    if (request.method === 'GET' && url.pathname === '/v1/files') {
      const file = await exportPath(url.searchParams.get('path'))
      const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW)
      try {
        const metadata = await handle.stat()
        if (!metadata.isFile() || metadata.size > maxExportBytes) throw new Error('File is unavailable for export')
        response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': metadata.size })
        await pipeline(handle.createReadStream({ autoClose: false }), response)
        return
      } finally {
        await handle.close()
      }
    }
    if (request.method === 'GET' && url.pathname === '/v1/images') {
      const path = vmPath(url.searchParams.get('path'))
      const handle = await open(path, constants.O_RDONLY)
      try {
        const metadata = await handle.stat()
        if (!metadata.isFile()) throw new Error('Image path must be a regular file')
        if (metadata.size > maxImageBytes) throw new Error(`Image exceeds the ${maxImageBytes} byte limit`)
        response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': metadata.size })
        await pipeline(handle.createReadStream({ autoClose: false }), response)
        return
      } finally {
        await handle.close()
      }
    }
    if (await desktopRoute(desktop, request, response, url, (limit) => body(request, limit))) return
    const match = url.pathname.match(/^\/v1\/operations\/([^/]+)(?:\/(cancel))?$/)
    if (request.method === 'GET' && match) {
      const operation = await findOperation(match[1]!); if (!operation) return json(response, 404, { error: 'not_found' })
      const waitMs = Math.min(Number(url.searchParams.get('waitMs')) || 0, maxPollWaitMs)
      if (waitMs > 0) {
        const state = live.get(operation.id); if (state) state.longPolled = true
        await waitForChange(operation, waitMs, response)
      }
      if (response.destroyed) return
      return jsonOperation(response, 200, operation)
    }
    if (request.method === 'POST' && match?.[2] === 'cancel') {
      const operation = await findOperation(match[1]!); if (!operation) return json(response, 404, { error: 'not_found' })
      operation.status = 'cancelled'; stopped(operation)
      syncLiveOutput(operation)
      const child = children.get(operation.id); if (child) killProcessGroup(child, 'SIGTERM')
      desktopCancels.get(operation.id)?.abort()
      await saveOperation(operation); return jsonOperation(response, 202, operation)
    }
    if (request.method === 'POST' && url.pathname === '/v1/operations') {
      const input = JSON.parse((await body(request)).toString('utf8')) as { id?: string; type?: string; args?: Record<string, unknown> }
      return jsonOperation(response, 200, await execute(input.id ?? randomUUID(), String(input.type ?? ''), input.args ?? {}))
    }
    const relayMatch = url.pathname.match(/^\/v1\/relay\/([^/]+)$/)
    if (request.method === 'POST' && relayMatch) {
      const result = JSON.parse((await body(request)).toString('utf8')) as unknown
      if (!isRecord(result) || typeof result.ok !== 'boolean') throw new Error('Invalid relay result')
      return relayRequests.get(relayMatch[1]!)?.settle(200, result) ? json(response, 200, { ok: true }) : json(response, 404, { error: 'not_found' })
    }
    json(response, 404, { error: 'not_found' })
  } catch (error) { json(response, 400, { error: error instanceof Error ? error.message : String(error) }) }
})

/** `pulpo files` in bash children reaches Pulpo through this socket; the server answers via POST /v1/relay/:id. */
const relayServer = createServer(async (request, response) => {
  try {
    if (request.method !== 'POST' || new URL(request.url ?? '/', 'http://relay').pathname !== '/v1/requests') return json(response, 404, { ok: false, error: 'not_found' })
    const input = JSON.parse((await body(request, maxRelayBody)).toString('utf8')) as unknown
    if (!isRecord(input) || typeof input.operationId !== 'string' || typeof input.command !== 'string' || !input.command || !isRecord(input.args)) {
      return json(response, 400, { ok: false, error: 'Invalid relay request' })
    }
    const operation = operations.get(input.operationId)
    if (operation?.status !== 'running' || !children.has(operation.id)) return json(response, 409, { ok: false, error: relayUnavailable })
    if (response.destroyed) return
    const id = randomUUID()
    const state = live.get(operation.id)
    const timer = setTimeout(() => settle(504, { ok: false, error: 'Pulpo did not answer in time' }), relayTimeoutMs)
    // Older Pulpo servers poll without waitMs and never answer; fail fast instead of holding the CLI for the full timeout.
    const handshake = state?.longPolled ? undefined : setTimeout(() => {
      if (!state?.longPolled) settle(503, { ok: false, error: 'This Pulpo server does not support pulpo files yet' })
    }, relayHandshakeMs)
    const settle = (status: number, value: unknown) => {
      if (!relayRequests.delete(id)) return false
      clearTimeout(timer); clearTimeout(handshake); json(response, status, value); return true
    }
    relayRequests.set(id, { id, operationId: operation.id, command: input.command, args: input.args, settle })
    response.once('close', () => { relayRequests.delete(id); clearTimeout(timer); clearTimeout(handshake) })
    wake(operation.id)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    json(response, message === bodyTooLarge ? 413 : 400, { ok: false, error: message })
  }
})

async function listenRelay(): Promise<void> {
  await rm(relaySocket, { force: true })
  await new Promise<void>((resolveListen, reject) => {
    relayServer.once('error', reject)
    relayServer.listen(relaySocket, () => { relayServer.off('error', reject); resolveListen() })
  })
  await chmod(relaySocket, 0o600)
}

/** A relay failure only costs bash commands `pulpo files`; every other tool keeps working. */
export const relayReady = listenRelay().then(() => true, (error: unknown) => {
  process.stderr.write(`pulpo relay socket unavailable at ${relaySocket}: ${error instanceof Error ? error.message : String(error)}\n`)
  return false
})
export { server, relayServer, desktop }

server.listen(port, '0.0.0.0', () => process.stdout.write(`pulpo workspace daemon listening on ${(server.address() as import('node:net').AddressInfo).port}\n`))

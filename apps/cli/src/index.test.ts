import { PassThrough } from 'node:stream'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { catalogIconContentType, createProgram, preflightModelBody } from './index.js'
import { addContext, loadConfig, macosKeychainWriteCommand, resolveConnection } from './config.js'
import { confirmExact, readSecret, writeOutput } from './io.js'

function commandNames(program: ReturnType<typeof createProgram>, group: string): string[] {
  return program.commands.find((command) => command.name() === group)?.commands.map((command) => command.name()) ?? []
}

function nestedCommandNames(program: ReturnType<typeof createProgram>, group: string, child: string): string[] {
  return program.commands.find((command) => command.name() === group)?.commands
    .find((command) => command.name() === child)?.commands.map((command) => command.name()) ?? []
}

describe('Pulpo CLI command surface', () => {
  it('exposes the operator command groups and omits restore', () => {
    const program = createProgram({ stdin: new PassThrough() as never, stdout: new PassThrough(), stderr: new PassThrough() })
    expect(program.commands.map((command) => command.name())).toEqual(expect.arrayContaining([
      'context', 'auth', 'token', 'instance', 'settings', 'provider', 'lab', 'icon', 'model', 'speech-model', 'user',
      'usage', 'audit', 'workspace', 'banner', 'job', 'export', 'backup',
    ]))
    expect(commandNames(program, 'settings')).toEqual(expect.arrayContaining(['get', 'set', 'edit', 'schema', 'export', 'diff', 'apply']))
    expect(commandNames(program, 'usage')).toContain('payloads')
    expect(commandNames(program, 'auth')).toContain('2fa')
    expect(nestedCommandNames(program, 'auth', '2fa')).toEqual(expect.arrayContaining([
      'status', 'setup', 'confirm', 'regenerate-recovery-codes', 'disable',
    ]))
    expect(commandNames(program, 'model')).toContain('icons')
    expect(commandNames(program, 'model')).toContain('test')
    expect(commandNames(program, 'speech-model')).toEqual(expect.arrayContaining(['list', 'get', 'create', 'update', 'delete', 'preset', 'test-voice']))
    expect(commandNames(program, 'speech-model')).not.toContain('preview')
    expect(commandNames(program, 'icon')).toEqual(expect.arrayContaining(['list', 'get', 'upload', 'update', 'delete']))
    expect(commandNames(program, 'backup')).not.toContain('restore')
    expect(commandNames(program, 'user')).toEqual(expect.arrayContaining([
      'approve', 'role', 'block', 'unblock', 'balance', 'storage', 'reset-link', 'delete',
    ]))
  })

  it('defines stable machine and safety flags', () => {
    const program = createProgram({ stdin: new PassThrough() as never, stdout: new PassThrough(), stderr: new PassThrough() })
    const flags = program.options.map((option) => option.long)
    expect(flags).toEqual(expect.arrayContaining(['--context', '--url', '--json', '--no-color', '--yes', '--verbose']))
  })

  it('recognizes supported catalog icon file types', () => {
    expect(catalogIconContentType('brand.svg')).toBe('image/svg+xml')
    expect(catalogIconContentType('brand.SVG')).toBe('image/svg+xml')
    expect(catalogIconContentType('brand.webp')).toBe('image/webp')
    expect(catalogIconContentType('brand.gif')).toBeNull()
  })

  it('lists and filters canonical preset icons locally in machine mode', async () => {
    const stdout = new PassThrough()
    let createdClient = false
    const program = createProgram(
      { stdin: new PassThrough() as never, stdout, stderr: new PassThrough() },
      { createClient: () => { createdClient = true; throw new Error('unexpected client') } },
    )
    await program.parseAsync(['node', 'pulpo', 'model', 'icons', 'CAMERA', '--json'])
    const rows = JSON.parse(stdout.read().toString()) as Array<{ name: string }>
    expect(rows).toContainEqual({ name: 'camera' })
    expect(rows.every(({ name }) => name.includes('camera'))).toBe(true)
    expect(createdClient).toBe(false)
  })

  it('preflights model preset and choice icons', () => {
    expect(preflightModelBody({
      presets: [{
        id: 'media', name: 'Media', icon: 'camera',
        choices: [{ id: 'chart', displayName: 'Chart', icon: 'chart-no-axes-column', action: { type: 'none' } }],
      }],
    })).toBeTruthy()
    expect(() => preflightModelBody({
      presets: [{
        id: 'bad', name: 'Bad', icon: 'not-a-lucide-icon',
        choices: [{ id: 'on', displayName: 'On', action: { type: 'none' } }],
      }],
    })).toThrow('pulpo model icons')
  })

  it('accepts the global URL option after context add', async () => {
    const root = await mkdtemp(join(tmpdir(), 'pulpo-cli-context-test-'))
    const previous = process.env.XDG_CONFIG_HOME
    const io = { stdin: new PassThrough() as never, stdout: new PassThrough(), stderr: new PassThrough() }
    try {
      process.env.XDG_CONFIG_HOME = root
      const program = createProgram(io)
      await program.parseAsync(['node', 'pulpo', 'context', 'add', 'production', '--url', 'https://pulpo.baby'])
      expect(await loadConfig()).toEqual({
        currentContext: 'production',
        contexts: { production: { url: 'https://pulpo.baby' } },
      })
    } finally {
      if (previous === undefined) delete process.env.XDG_CONFIG_HOME
      else process.env.XDG_CONFIG_HOME = previous
      await rm(root, { recursive: true, force: true })
    }
  })

  it('keeps macOS Keychain secret data out of process arguments', () => {
    const invocation = macosKeychainWriteCommand('production')
    expect(invocation.command).toBe('/usr/bin/expect')
    expect(invocation.args.join(' ')).not.toContain('production')
    expect(invocation.env.PULPO_CLI_KEYCHAIN_CONTEXT).toBe('production')
  })

  it('reads noninteractive secrets from injected stdin and requires --yes in machine mode', async () => {
    const stdin = new PassThrough()
    const io = { stdin: stdin as never, stdout: new PassThrough(), stderr: new PassThrough() }
    stdin.end('correct horse battery staple\n')
    await expect(readSecret(io, 'Password: ')).resolves.toBe('correct horse battery staple')
    await expect(confirmExact(io, 'resource-id', false, true)).rejects.toThrow('--yes')
    await expect(confirmExact(io, 'resource-id', true, true)).resolves.toBeUndefined()
  })

  it('does not leak a stored credential to a URL override', async () => {
    const root = await mkdtemp(join(tmpdir(), 'pulpo-cli-test-'))
    const previous = {
      xdg: process.env.XDG_CONFIG_HOME,
      url: process.env.PULPO_URL,
      token: process.env.PULPO_TOKEN,
      context: process.env.PULPO_CONTEXT,
    }
    try {
      process.env.XDG_CONFIG_HOME = root
      delete process.env.PULPO_URL
      delete process.env.PULPO_TOKEN
      delete process.env.PULPO_CONTEXT
      await addContext('production', 'https://one.example.com')
      await mkdir(join(root, 'pulpo'), { recursive: true })
      await writeFile(join(root, 'pulpo', 'credentials.json'), JSON.stringify({ production: 'stored-token' }), { mode: 0o600 })

      process.env.PULPO_URL = 'https://two.example.com'
      expect(await resolveConnection({})).toMatchObject({ url: 'https://two.example.com', token: null })
      process.env.PULPO_TOKEN = 'environment-token'
      expect(await resolveConnection({})).toMatchObject({ url: 'https://two.example.com', token: 'environment-token' })
      await expect(addContext('__proto__', 'https://one.example.com')).rejects.toThrow('Context names')
    } finally {
      for (const [key, value] of Object.entries(previous)) {
        const name = key === 'xdg' ? 'XDG_CONFIG_HOME' : `PULPO_${key.toUpperCase()}`
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
      }
      await rm(root, { recursive: true, force: true })
    }
  })

  it('reuses instance info without issuing a duplicate /info request', async () => {
    const previous = { url: process.env.PULPO_URL, token: process.env.PULPO_TOKEN }
    process.env.PULPO_URL = 'https://pulpo.example.test'
    delete process.env.PULPO_TOKEN
    const stdout = new PassThrough()
    const info = vi.fn(async () => ({ managementApiVersion: 1, capabilities: ['catalog'] }))
    try {
      const program = createProgram(
        { stdin: new PassThrough() as never, stdout, stderr: new PassThrough() },
        { createClient: () => ({ info }) as never },
      )
      await program.parseAsync(['node', 'pulpo', 'instance', 'info', '--json'])
      expect(info).toHaveBeenCalledTimes(1)
      expect(JSON.parse(stdout.read().toString())).toEqual({ managementApiVersion: 1, capabilities: ['catalog'] })
    } finally {
      if (previous.url === undefined) delete process.env.PULPO_URL
      else process.env.PULPO_URL = previous.url
      if (previous.token === undefined) delete process.env.PULPO_TOKEN
      else process.env.PULPO_TOKEN = previous.token
    }
  })

  it('streams backup and export downloads and falls back to buffered download when needed', async () => {
    const root = await mkdtemp(join(tmpdir(), 'pulpo-cli-download-test-'))
    const previous = { url: process.env.PULPO_URL, token: process.env.PULPO_TOKEN }
    process.env.PULPO_URL = 'https://pulpo.example.test'
    process.env.PULPO_TOKEN = 'test-token'
    try {
      const streamOutput = join(root, 'backup.tar.gz')
      const downloadStream = vi.fn(async () => ({
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array([1, 2, 3, 4]))
            controller.close()
          },
        }),
        contentType: 'application/gzip',
        filename: 'server-backup.tar.gz',
      }))
      const download = vi.fn()
      const stdout1 = new PassThrough()
      const streamedProgram = createProgram(
        { stdin: new PassThrough() as never, stdout: stdout1, stderr: new PassThrough() },
        {
          createClient: () => ({
            info: async () => ({ managementApiVersion: 1, capabilities: ['backups'] }),
            downloadStream,
            download,
          }) as never,
        },
      )
      await streamedProgram.parseAsync(['node', 'pulpo', 'backup', 'download', 'bak-1', '-o', streamOutput, '--json'])
      expect(downloadStream).toHaveBeenCalledWith('/api/management/v1/backups/bak-1/download')
      expect(download).not.toHaveBeenCalled()
      expect(new Uint8Array(await readFile(streamOutput))).toEqual(new Uint8Array([1, 2, 3, 4]))
      expect(JSON.parse(stdout1.read().toString())).toEqual({
        id: 'bak-1',
        output: streamOutput,
        filename: 'server-backup.tar.gz',
      })

      const bufferedOutput = join(root, 'export.json')
      const fallbackDownload = vi.fn(async () => ({
        bytes: new Uint8Array([9, 8, 7]),
        contentType: 'application/json',
        filename: null,
      }))
      const stdout2 = new PassThrough()
      const bufferedProgram = createProgram(
        { stdin: new PassThrough() as never, stdout: stdout2, stderr: new PassThrough() },
        {
          createClient: () => ({
            info: async () => ({ managementApiVersion: 1, capabilities: ['exports'] }),
            download: fallbackDownload,
          }) as never,
        },
      )
      await bufferedProgram.parseAsync(['node', 'pulpo', 'export', 'download', 'exp-1', '-o', bufferedOutput, '--json'])
      expect(fallbackDownload).toHaveBeenCalledWith('/api/management/v1/exports/exp-1/download')
      expect(new Uint8Array(await readFile(bufferedOutput))).toEqual(new Uint8Array([9, 8, 7]))
      expect(JSON.parse(stdout2.read().toString())).toEqual({
        id: 'exp-1',
        output: bufferedOutput,
        filename: 'export.json',
      })
    } finally {
      if (previous.url === undefined) delete process.env.PULPO_URL
      else process.env.PULPO_URL = previous.url
      if (previous.token === undefined) delete process.env.PULPO_TOKEN
      else process.env.PULPO_TOKEN = previous.token
      await rm(root, { recursive: true, force: true })
    }
  })

  it('writes table output in a single stdout write call', () => {
    const chunks: string[] = []
    const stdout = new PassThrough()
    const writeSpy = vi.spyOn(stdout, 'write').mockImplementation(((chunk: unknown) => {
      chunks.push(String(chunk))
      return true
    }) as never)
    writeOutput(
      { stdin: new PassThrough() as never, stdout, stderr: new PassThrough() },
      [{ id: '1', name: 'alpha' }, { id: '2', name: 'beta-longer' }],
      false,
    )
    expect(writeSpy).toHaveBeenCalledTimes(1)
    expect(chunks.join('')).toBe([
      'id  name       ',
      '--  -----------',
      '1   alpha      ',
      '2   beta-longer',
      '',
    ].join('\n'))
  })
})

import path from 'node:path'
import { pathToFileURL } from 'node:url'
import squirrelStartup from 'electron-squirrel-startup'
import {
  app,
  autoUpdater,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  net,
  protocol,
  session,
  shell,
} from 'electron'
import { updateElectronApp, UpdateSourceType } from 'update-electron-app'
import log from 'electron-log/main'
import type { DesktopCommand, DesktopNewFileKind, DesktopSignedInAccounts, DesktopStoredSession } from './globals'
import { clearStoredSession, loadSignedInAccounts, loadStoredSession, storeSession, storeSignedInAccounts } from './session-store'
import {
  DESKTOP_ORIGIN,
  desktopDevelopmentRequestHeaders,
  desktopDevelopmentResponseHeaders,
  desktopPermissionAllowed,
  isAllowedPresenterWindowOpen,
  isTrustedRendererUrl,
  rendererAssetHeaders,
  rendererAssetPath,
  rendererCsp,
  validatedExternalUrl,
  validatedProtocolUrl,
} from './security'
import { loadWindowState, MIN_WINDOW_HEIGHT, MIN_WINDOW_WIDTH, saveWindowState } from './window-state'
import { DesktopUpdater, type ManualUpdateCheckResult } from './updater'
import { desktopUpdatesSupported } from './update-support'
import { prepareDesktopDownload } from './downloads'
import { fileMenuItems, newFileKinds } from './file-menu'
import { AccountResolver, userIdFromMe } from './computer/account'
import { controlHelperCommand } from './computer/control/helper'
import { COMPUTER_CHANGES_CHANGED_CHANNEL, registerComputerIpc } from './computer/ipc'
import { ComputerService } from './computer/service'

const WINDOWS_APP_USER_MODEL_ID = 'com.squirrel.Pulpo.Pulpo'

const developmentUrl = typeof MAIN_WINDOW_VITE_DEV_SERVER_URL === 'string'
  ? MAIN_WINDOW_VITE_DEV_SERVER_URL
  : undefined
const rendererOrigin = developmentUrl ? new URL(developmentUrl).origin : DESKTOP_ORIGIN
const pendingProtocolUrls: string[] = []
let mainWindow: BrowserWindow | null = null
let rendererReady = false
/** Whether the page shows Files tabs, which take over Cmd/Ctrl+W (see file-menu). */
let filesTabsShown = false
let newFileMenuKinds: DesktopNewFileKind[] = []
let desktopUpdater: DesktopUpdater | null = null
let computer: ComputerService | null = null

log.initialize({ preload: false })

if (process.platform === 'win32') app.setAppUserModelId(WINDOWS_APP_USER_MODEL_ID)

const hasSingleInstanceLock = !squirrelStartup && app.requestSingleInstanceLock()
if (!squirrelStartup && !hasSingleInstanceLock) {
  app.quit()
}

function sendCommand(command: DesktopCommand): void {
  mainWindow?.webContents.send('desktop:command', command)
}

function applicationMenu(): Menu {
  const updateState = desktopUpdater?.getState()
  const updateReady = updateState?.status === 'ready'
  const updateBusy = updateState?.status === 'checking' || updateState?.status === 'downloading'
  return Menu.buildFromTemplate([
    {
      label: 'Pulpo',
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: () => sendCommand('settings') },
        {
          label: 'Check for Updates…',
          visible: desktopUpdatesSupported(app.isPackaged, process.platform, process.arch),
          enabled: !updateBusy && !updateReady,
          click: () => desktopUpdater?.checkForUpdates(),
        },
        {
          label: updateReady ? `Restart to Update to v${updateState.version}` : 'Restart to Update',
          visible: updateReady,
          click: () => desktopUpdater?.restartAndInstall(),
        },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    { label: 'File', submenu: fileMenuItems(filesTabsShown, sendCommand, newFileMenuKinds) },
    { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
    {
      label: 'View',
      submenu: [
        { role: 'reload', visible: !app.isPackaged },
        { role: 'forceReload', visible: !app.isPackaged },
        { role: 'toggleDevTools', visible: !app.isPackaged },
        { type: 'separator', visible: !app.isPackaged },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    { label: 'Window', submenu: [{ role: 'minimize' }, { role: 'zoom' }, { type: 'separator' }, { role: 'front' }] },
  ])
}

function updateApplicationMenu(): void {
  Menu.setApplicationMenu(applicationMenu())
}

function publishUpdateState(): void {
  updateApplicationMenu()
}

function showManualUpdateCheckResult(result: ManualUpdateCheckResult): void {
  const options: Electron.MessageBoxOptions = result === 'up-to-date'
    ? {
        type: 'info',
        title: 'Software Update',
        message: 'Pulpo is up to date.',
        detail: `Pulpo v${app.getVersion()} is currently the newest version available.`,
      }
    : {
        type: 'error',
        title: 'Software Update',
        message: 'Unable to check for updates.',
        detail: 'Check your internet connection and try again.',
      }
  if (mainWindow && !mainWindow.isDestroyed()) void dialog.showMessageBox(mainWindow, options)
  else void dialog.showMessageBox(options)
}

function initializeDesktopUpdater(): void {
  desktopUpdater = new DesktopUpdater({
    enabled: desktopUpdatesSupported(app.isPackaged, process.platform, process.arch),
    autoUpdater,
    startUpdates: () => updateElectronApp({
      updateSource: {
        type: UpdateSourceType.ElectronPublicUpdateService,
        repo: 'IsaacThoman/pulpo',
      },
      updateInterval: '1 hour',
      logger: log,
      notifyUser: false,
    }),
    onStateChanged: publishUpdateState,
    onManualCheckResult: showManualUpdateCheckResult,
    onError: (error) => log.error('Desktop updater failed', error),
  })
}

function assertTrustedSender(event: Electron.IpcMainInvokeEvent): void {
  if (!event.senderFrame || !isTrustedRendererUrl(event.senderFrame.url, developmentUrl)) throw new Error('Untrusted renderer.')
}

function trustedWindow(event: Electron.IpcMainInvokeEvent): BrowserWindow {
  assertTrustedSender(event)
  const window = BrowserWindow.fromWebContents(event.sender)
  if (!window || window !== mainWindow) throw new Error('Untrusted window.')
  return window
}

function validInstanceOrigin(value: string): string {
  const instance = new URL(value)
  const localhost = ['localhost', '127.0.0.1', '[::1]'].includes(instance.hostname)
  if (instance.username || instance.password || (instance.protocol !== 'https:' && !(developmentUrl && localhost && instance.protocol === 'http:'))) {
    throw new Error('Invalid instance URL.')
  }
  return instance.origin
}

function validStoredSession(value: unknown): DesktopStoredSession {
  if (!value || typeof value !== 'object') throw new Error('Invalid session.')
  const candidate = value as Partial<DesktopStoredSession>
  if (typeof candidate.instanceUrl !== 'string' || typeof candidate.token !== 'string' || candidate.token.length < 32 || typeof candidate.expiresAt !== 'string') {
    throw new Error('Invalid session.')
  }
  const instanceUrl = validInstanceOrigin(candidate.instanceUrl)
  if (!Number.isFinite(Date.parse(candidate.expiresAt))) throw new Error('Invalid session expiry.')
  return { instanceUrl, token: candidate.token, expiresAt: candidate.expiresAt }
}

function validSignedInAccounts(value: unknown): DesktopSignedInAccounts {
  if (!value || typeof value !== 'object') throw new Error('Invalid accounts.')
  const candidate = value as Partial<DesktopSignedInAccounts>
  if (typeof candidate.instanceUrl !== 'string' || !Array.isArray(candidate.accounts)) throw new Error('Invalid accounts.')
  const accounts = candidate.accounts.map((account: unknown) => {
    const { userId, token, expiresAt } = (account ?? {}) as Record<string, unknown>
    if (typeof userId !== 'string' || !/^[0-9a-f-]{36}$/i.test(userId) || typeof token !== 'string' || token.length < 32
      || typeof expiresAt !== 'string' || !Number.isFinite(Date.parse(expiresAt))) throw new Error('Invalid account.')
    return { userId, token, expiresAt }
  })
  return { instanceUrl: validInstanceOrigin(candidate.instanceUrl), accounts }
}

/** Asks the instance which account a stored token belongs to; the stored session does not say. */
async function fetchComputerUserId(origin: string, token: string): Promise<string | null> {
  const response = await net.fetch(new URL('/api/mobile/me', origin).toString(), {
    headers: { authorization: `Bearer ${token}` },
    credentials: 'omit',
    bypassCustomProtocolHandlers: true,
    signal: AbortSignal.timeout(15_000),
  })
  return response.ok ? userIdFromMe(await response.json()) : null
}

/** Shows a native question on the main window when there is one. */
function showMessageBox(options: Electron.MessageBoxOptions): Promise<Electron.MessageBoxReturnValue> {
  return mainWindow && !mainWindow.isDestroyed() ? dialog.showMessageBox(mainWindow, options) : dialog.showMessageBox(options)
}

/**
 * The agent's question about an app arrives while the user may be working elsewhere. The app asks
 * for attention the way the system offers (a bouncing Dock icon, a flashing taskbar button) and
 * does not take the focus itself. Returns what stops asking.
 */
function requestAttention(): () => void {
  if (process.platform === 'darwin') {
    const bounce = app.dock?.bounce('critical')
    return () => { if (bounce !== undefined) app.dock?.cancelBounce(bounce) }
  }
  const window = mainWindow
  if (!window || window.isDestroyed() || window.isFocused()) return () => undefined
  window.flashFrame(true)
  return () => { if (!window.isDestroyed()) window.flashFrame(false) }
}

function createComputerService(): ComputerService {
  // The helper that sees and controls other apps (forge.config.ts puts it among the app's
  // resources): one binary on macOS, a folder of sources on Windows. A checkout runs it from `native`.
  const controlHelperDirectory = process.platform === 'darwin'
    ? (app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), 'native', 'build', 'macos'))
    : (app.isPackaged ? path.join(process.resourcesPath, 'pulpo-control') : path.join(app.getAppPath(), 'native', 'windows'))
  const controlHelper = controlHelperCommand(process.platform, controlHelperDirectory, process.env)
  return new ComputerService({
    userData: app.getPath('userData'),
    home: app.getPath('home'),
    platform: process.platform,
    arch: process.arch,
    osVersion: () => process.getSystemVersion(),
    allowHttpLocalhost: !app.isPackaged,
    accounts: new AccountResolver({ loadSession: loadStoredSession, fetchUserId: fetchComputerUserId }),
    chooseFolder: async () => {
      const options: Electron.OpenDialogOptions = { title: 'Choose a folder for Pulpo Agent', buttonLabel: 'Choose', properties: ['openDirectory', 'createDirectory'] }
      const result = mainWindow && !mainWindow.isDestroyed() ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options)
      return result.canceled ? null : result.filePaths[0] ?? null
    },
    confirm: async (message, detail) => {
      const result = await showMessageBox({ type: 'warning', message, detail, buttons: ['Allow', 'Cancel'], defaultId: 1, cancelId: 1, noLink: true })
      return result.response === 0
    },
    ...(controlHelper ? {
      appControl: {
        helper: controlHelper,
        // Every window of the app belongs to this process; the agent is never shown them.
        excludePids: [process.pid],
        confirmApp: async (message, detail, signal) => {
          const settled = requestAttention()
          try {
            // An aborted question closes with its cancel button.
            const result = await showMessageBox({ type: 'question', message, detail, buttons: ['Allow', 'Don’t Allow'], defaultId: 1, cancelId: 1, noLink: true, signal })
            return result.response === 0 && !signal.aborted
          } finally { settled() }
        },
      },
    } : {}),
    trash: (target) => shell.trashItem(target),
    onChangesChanged: () => mainWindow?.webContents.send(COMPUTER_CHANGES_CHANGED_CHANNEL),
    // Built beside main.cjs by the Forge Vite build (forge.config.ts); the launchers run it with this executable as Node.
    pulpoCli: { executable: process.execPath, source: path.join(__dirname, 'pulpo-cli.cjs') },
    onError: (message, error) => log.warn(message, error),
  })
}

function registerIpc(): void {
  ipcMain.handle('desktop:session:load', async (event) => {
    assertTrustedSender(event)
    return loadStoredSession()
  })
  ipcMain.handle('desktop:session:store', async (event, value: unknown) => {
    assertTrustedSender(event)
    await storeSession(validStoredSession(value))
    void computer?.sessionChanged()
  })
  ipcMain.handle('desktop:session:clear', async (event) => {
    assertTrustedSender(event)
    await clearStoredSession()
    void computer?.sessionChanged()
  })
  ipcMain.handle('desktop:accounts:load', async (event) => {
    assertTrustedSender(event)
    return loadSignedInAccounts()
  })
  ipcMain.handle('desktop:accounts:store', async (event, value: unknown) => {
    assertTrustedSender(event)
    await storeSignedInAccounts(validSignedInAccounts(value))
  })
  ipcMain.handle('desktop:open-external', async (event, value: unknown) => {
    assertTrustedSender(event)
    if (typeof value !== 'string') throw new Error('Invalid URL.')
    await shell.openExternal(validatedExternalUrl(value, !app.isPackaged))
  })
  ipcMain.handle('desktop:app-info', (event) => {
    assertTrustedSender(event)
    return { name: app.getName(), version: app.getVersion(), packaged: app.isPackaged }
  })
  ipcMain.handle('desktop:window:minimize', (event) => {
    trustedWindow(event).minimize()
  })
  ipcMain.handle('desktop:window:toggle-maximize', (event) => {
    const window = trustedWindow(event)
    if (window.isMaximized()) window.unmaximize()
    else window.maximize()
    return window.isMaximized()
  })
  ipcMain.handle('desktop:window:close', (event) => {
    trustedWindow(event).close()
  })
  ipcMain.handle('desktop:window:is-maximized', (event) => trustedWindow(event).isMaximized())
  ipcMain.handle('desktop:menu:files-tabs', (event, shown: unknown) => {
    trustedWindow(event)
    if (typeof shown !== 'boolean') throw new Error('Invalid menu state.')
    if (shown === filesTabsShown) return
    filesTabsShown = shown
    updateApplicationMenu()
  })
  ipcMain.handle('desktop:menu:new-files', (event, kinds: unknown) => {
    trustedWindow(event)
    const next = newFileKinds(kinds)
    if (next.join() === newFileMenuKinds.join()) return
    newFileMenuKinds = next
    updateApplicationMenu()
  })
  if (computer) registerComputerIpc(ipcMain, computer, assertTrustedSender)
}

function deliverProtocolUrl(value: string): void {
  let validated: string
  try {
    validated = validatedProtocolUrl(value)
  } catch {
    return
  }
  if (!mainWindow || !rendererReady) pendingProtocolUrls.push(validated)
  else mainWindow.webContents.send('desktop:protocol-url', validated)
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    mainWindow.focus()
  }
}

function registerRendererProtocol(): void {
  if (developmentUrl) return
  const rendererRoot = path.join(app.getAppPath(), `.vite/renderer/${MAIN_WINDOW_VITE_NAME}`)
  protocol.handle('https', async (request) => {
    const url = new URL(request.url)
    if (url.origin !== DESKTOP_ORIGIN) return net.fetch(request, { bypassCustomProtocolHandlers: true })
    const relative = rendererAssetPath(url.pathname)
    if (relative === null) return new Response('Not found', { status: 404 })
    const requested = relative || 'index.html'
    const asset = path.extname(requested) ? requested : 'index.html'
    const response = await net.fetch(pathToFileURL(path.join(rendererRoot, asset)).toString())
    const extraHeaders = Object.entries(rendererAssetHeaders(`/${asset}`))
    if (!extraHeaders.length) return response
    const headers = new Headers(response.headers)
    for (const [name, value] of extraHeaders) headers.set(name, value)
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
  })
}

function configureSession(): void {
  const contentsSession = session.defaultSession
  contentsSession.webRequest.onBeforeSendHeaders((details, callback) => {
    const targetsDevelopmentServer = developmentUrl
      && new URL(details.url).host === new URL(rendererOrigin).host
    callback({
      requestHeaders: developmentUrl && !targetsDevelopmentServer
        ? desktopDevelopmentRequestHeaders(details.requestHeaders, rendererOrigin)
        : details.requestHeaders,
    })
  })
  contentsSession.webRequest.onHeadersReceived((details, callback) => {
    if (developmentUrl) {
      return callback({
        responseHeaders: details.responseHeaders
          ? desktopDevelopmentResponseHeaders(details.responseHeaders, rendererOrigin)
          : undefined,
      })
    }
    const url = new URL(details.url)
    if (url.origin !== rendererOrigin) return callback({ responseHeaders: details.responseHeaders })
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [rendererCsp(url.pathname)],
      },
    })
  })
  contentsSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const requestingUrl = 'requestingUrl' in details && typeof details.requestingUrl === 'string'
      ? details.requestingUrl
      : webContents.getURL()
    const mediaTypes = 'mediaTypes' in details ? details.mediaTypes : undefined
    callback(desktopPermissionAllowed(requestingUrl, permission, mediaTypes, developmentUrl))
  })
  contentsSession.setPermissionCheckHandler((_webContents, permission, requestingOrigin, details) => {
    const requestingUrl = details.requestingUrl ?? requestingOrigin
    const mediaTypes = permission === 'media' ? [details.mediaType ?? 'unknown'] : undefined
    return desktopPermissionAllowed(requestingUrl, permission, mediaTypes, developmentUrl)
  })
  contentsSession.on('will-download', (_event, item, webContents) => {
    prepareDesktopDownload(item, isTrustedRendererUrl(webContents.getURL(), developmentUrl))
  })
}

async function createMainWindow(): Promise<void> {
  const state = await loadWindowState()
  const preload = path.join(__dirname, 'preload.cjs')
  const window = new BrowserWindow({
    ...state,
    minWidth: MIN_WINDOW_WIDTH,
    minHeight: MIN_WINDOW_HEIGHT,
    show: false,
    title: 'Pulpo',
    ...(process.platform === 'win32'
      ? { frame: false }
      : process.platform === 'darwin'
        ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 14, y: 14 } }
        : {}),
    backgroundColor: '#0a0a0a',
    webPreferences: {
      preload,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      devTools: !app.isPackaged,
    },
  })
  mainWindow = window
  if (state.maximized) window.maximize()
  window.webContents.setWindowOpenHandler(({ url, frameName }) => {
    if (isAllowedPresenterWindowOpen(frameName, url)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          autoHideMenuBar: true,
          backgroundColor: '#0a0a0a',
          webPreferences: {
            sandbox: true,
            contextIsolation: true,
            nodeIntegration: false,
            webSecurity: true,
            devTools: !app.isPackaged,
          },
        },
      }
    }
    // In-app links (e.g. middle-clicked sidebar chats) have no external equivalent; keep them out of the system browser.
    try {
      if (new URL(url).origin === rendererOrigin) return { action: 'deny' }
    } catch {
      return { action: 'deny' }
    }
    void shell.openExternal(validatedExternalUrl(url, !app.isPackaged)).catch(() => undefined)
    return { action: 'deny' }
  })
  window.webContents.on('will-navigate', (event, url) => {
    if (new URL(url).origin !== rendererOrigin) {
      event.preventDefault()
      void shell.openExternal(validatedExternalUrl(url, !app.isPackaged)).catch(() => undefined)
    }
  })
  window.webContents.on('did-finish-load', () => {
    rendererReady = true
    for (const url of pendingProtocolUrls.splice(0)) window.webContents.send('desktop:protocol-url', url)
  })
  window.webContents.on('did-start-loading', () => { rendererReady = false })
  // A page that reloads or crashes cannot take the tab items back off the menu; the new page adds them again.
  const resetFilesTabsMenu = () => {
    if (!filesTabsShown) return
    filesTabsShown = false
    updateApplicationMenu()
  }
  window.webContents.on('did-navigate', resetFilesTabsMenu)
  window.webContents.on('render-process-gone', resetFilesTabsMenu)
  window.on('closed', resetFilesTabsMenu)
  window.once('ready-to-show', () => window.show())
  window.on('close', () => { void saveWindowState(window) })
  const publishMaximizedState = () => window.webContents.send('desktop:window:maximized-changed', window.isMaximized())
  window.on('maximize', publishMaximizedState)
  window.on('unmaximize', publishMaximizedState)
  window.on('closed', () => {
    rendererReady = false
    if (mainWindow === window) mainWindow = null
  })
  await window.loadURL(developmentUrl ?? DESKTOP_ORIGIN)
}

if (hasSingleInstanceLock) {
  app.on('open-url', (event, url) => {
    event.preventDefault()
    deliverProtocolUrl(url)
  })

  app.on('second-instance', (_event, argv) => {
    const callback = argv.find((value) => value.startsWith('pulpo://'))
    if (callback) deliverProtocolUrl(callback)
    else if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.show()
      mainWindow.focus()
    }
  })

  app.whenReady().then(async () => {
    app.setName('Pulpo')
    if (process.defaultApp && process.argv[1]) {
      app.setAsDefaultProtocolClient('pulpo', process.execPath, [path.resolve(process.argv[1])])
    } else {
      app.setAsDefaultProtocolClient('pulpo')
    }
    registerRendererProtocol()
    configureSession()
    initializeDesktopUpdater()
    computer = createComputerService()
    void computer.cleanup().catch((error) => log.warn('Computer cleanup failed', error))
    // Commands the agent started must not outlive the app that answers for them.
    app.on('before-quit', () => { void computer?.shutdown() })
    registerIpc()
    updateApplicationMenu()
    await createMainWindow()
    desktopUpdater?.start()
    const initialCallback = process.argv.find((value) => value.startsWith('pulpo://'))
    if (initialCallback) deliverProtocolUrl(initialCallback)
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) void createMainWindow()
    })
  }).catch((error) => {
    dialog.showErrorBox('Pulpo could not start', error instanceof Error ? error.message : String(error))
    app.quit()
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
}

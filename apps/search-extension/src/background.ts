import { bangSuggestions } from './bang-resolver'
import { extension } from './extension-api'
import { bangNavigationRule, destinationUrl, hostPattern, parseOrigin } from './instance'
import { readLocalOrigin, readSettings, refreshPreferences } from './storage'

let cachedSettings: ReturnType<typeof readSettings> | undefined

function invalidateSettings() {
  cachedSettings = undefined
}

function getSettings() {
  if (!cachedSettings) {
    const pending = readSettings()
    cachedSettings = pending
    void pending.catch(() => {
      if (cachedSettings === pending) cachedSettings = undefined
    })
  }
  return cachedSettings
}

extension.storage.onChanged?.addListener((_changes, areaName) => {
  if (!areaName || areaName === 'local' || areaName === 'sync') invalidateSettings()
})

let ruleUpdate = Promise.resolve<unknown>(undefined)
function queueRuleUpdate(update: () => Promise<unknown>) {
  const pending = ruleUpdate.then(update)
  ruleUpdate = pending.catch(() => undefined)
  return pending
}

async function installRule(origin: URL) {
  const api = extension.declarativeNetRequest
  if (!api) return
  const granted = await extension.permissions.contains({ origins: [hostPattern(origin)] })
  await api.updateDynamicRules({
    removeRuleIds: [1],
    addRules: granted ? [bangNavigationRule(origin.origin, extension.runtime.getURL('redirect.html'))] : [],
  })
}

function restoreRule() {
  return queueRuleUpdate(async () => {
    const settings = await extension.storage.local.get('origin')
    await installRule(new URL(readLocalOrigin(settings.origin)))
  })
}

async function changeOrigin(value: string) {
  const origin = parseOrigin(value)
  if (!origin) return false
  const allowed = await extension.permissions.contains({ origins: [hostPattern(origin)] })
  if (!allowed) return false
  const settings = await extension.storage.local.get('origin')
  const previous = new URL(readLocalOrigin(settings.origin))
  await installRule(origin)
  try {
    await extension.storage.local.set({ origin: origin.origin })
    invalidateSettings()
  } catch (error) {
    await installRule(previous)
    throw error
  }
  return true
}

const refreshes = new Map<string, ReturnType<typeof refreshPreferences>>()
async function refreshAccount() {
  const current = await getSettings()
  const pending = refreshes.get(current.origin)
  if (pending) return pending
  const refresh = refreshPreferences(current).finally(() => {
    refreshes.delete(current.origin)
    invalidateSettings()
  })
  refreshes.set(current.origin, refresh)
  return refresh
}

for (const event of [extension.runtime.onInstalled, extension.runtime.onStartup]) {
  event.addListener(() => {
    void restoreRule().catch(() => undefined)
    void refreshAccount()
  })
}
for (const event of [extension.permissions.onAdded, extension.permissions.onRemoved]) {
  event.addListener(() => { void restoreRule().catch(() => undefined) })
}

extension.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== extension.runtime.id) return
  if (message === 'refresh') {
    void refreshAccount().then(reply)
    return true
  }
  if (message && typeof message === 'object' && 'origin' in message && typeof message.origin === 'string') {
    const origin = message.origin
    void queueRuleUpdate(() => changeOrigin(origin)).then(reply, () => reply(false))
    return true
  }
})

function escapeDescription(description: string) {
  return description.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

const omnibox = extension.omnibox
omnibox?.setDefaultSuggestion({ description: 'Search with Pulpo or type ! to find a shortcut' })
omnibox?.onInputChanged.addListener((text, suggest) => {
  void getSettings().then(({ bangs }) => {
    suggest(bangSuggestions(text, bangs).map(({ bang, content }) => ({
      content,
      description: escapeDescription('!' + bang.trigger + ' · ' + bang.name),
    })))
  })
})
omnibox?.onInputEntered.addListener((text, disposition) => {
  void getSettings().then(({ origin, bangs }) => {
    const url = destinationUrl(origin, text.trim(), bangs)
    return disposition === 'currentTab'
      ? extension.tabs.update({ url })
      : extension.tabs.create({ url, active: disposition === 'newForegroundTab' })
  }).catch(() => undefined)
})

import { bangSuggestions, searchBangs } from './bang-resolver'
import { extension } from './extension-api'
import { defaultOrigin, destinationUrl, hostPattern, parseOrigin } from './instance'
import { readSettings } from './storage'

const SYNC_FRESH_MS = 60_000
const query = document.querySelector<HTMLInputElement>('#query')!
const originInput = document.querySelector<HTMLInputElement>('#origin')!
const searchTemplate = document.querySelector<HTMLInputElement>('#search-template')!
const originStatus = document.querySelector<HTMLElement>('#origin-status')!
const syncStatus = document.querySelector<HTMLElement>('#sync-status')!
const syncButton = document.querySelector<HTMLButtonElement>('#sync')!
const bangList = document.querySelector<HTMLUListElement>('#bangs')!
let settings: Awaited<ReturnType<typeof readSettings>>

function renderBangs() {
  const matches = bangSuggestions(query.value, settings.bangs)
  const choices = matches.length ? matches : searchBangs('', settings.bangs).slice(0, 6).map(bang => ({
    bang,
    content: '!' + bang.trigger + ' ' + query.value.replace(/^!\S*\s*/, ''),
  }))
  bangList.replaceChildren(...choices.map(({ bang, content }) => {
    const item = document.createElement('li')
    const button = document.createElement('button')
    const trigger = document.createElement('code')
    trigger.textContent = '!' + bang.trigger
    button.type = 'button'
    button.append(trigger, ' ' + bang.name)
    button.addEventListener('click', () => {
      query.value = content
      query.focus()
      renderBangs()
    })
    item.append(button)
    return item
  }))
}

async function reloadSettings() {
  settings = await readSettings()
  document.documentElement.dataset.theme = settings.theme
  searchTemplate.value = settings.origin + '/search?q=%s'
  renderBangs()
}

async function sync() {
  if (syncButton.disabled) return
  syncButton.disabled = true
  syncStatus.textContent = 'Syncing…'
  const status = await extension.runtime.sendMessage('refresh').catch(() => 'offline')
  await reloadSettings()
  syncStatus.textContent = status === 'synced' ? 'Account preferences synced'
    : status === 'signed-out' ? 'Sign in to Pulpo Search to sync'
      : settings.accountId ? 'Using saved preferences' : 'Account sync unavailable'
  syncButton.disabled = false
}

query.addEventListener('input', () => { if (settings) renderBangs() })
searchTemplate.addEventListener('focus', () => searchTemplate.select())
syncButton.addEventListener('click', () => { pendingSync = sync() })

document.querySelector('#search-form')!.addEventListener('submit', event => {
  event.preventDefault()
  const text = query.value.trim()
  if (!text) return
  const load = settings ? Promise.resolve(settings) : readSettings()
  void load.then(({ origin, bangs }) => extension.tabs.create({ url: destinationUrl(origin, text, bangs) }))
    .catch(() => { syncStatus.textContent = 'Could not open a search tab' })
})

document.querySelector('#origin-form')!.addEventListener('submit', event => {
  event.preventDefault()
  const origin = parseOrigin(originInput.value)
  if (!origin) {
    originStatus.textContent = 'Enter an HTTPS origin or a local development address.'
    return
  }
  const requested = { origins: [hostPattern(origin)] }
  const previous = new URL(settings?.origin ?? defaultOrigin)
  const save = event.currentTarget as HTMLFormElement
  const button = save.querySelector('button')!
  button.disabled = true
  void extension.permissions.request(requested).then(async granted => {
    if (!granted) {
      originStatus.textContent = 'Allow access to this instance to use it.'
      return
    }
    if (await extension.runtime.sendMessage({ origin: origin.origin }) !== true) throw new Error('Could not save origin.')
    originInput.value = origin.origin
    originStatus.textContent = 'Search instance saved.'
    if (previous.origin !== defaultOrigin && hostPattern(previous) !== hostPattern(origin)) {
      await extension.permissions.remove({ origins: [hostPattern(previous)] }).catch(() => undefined)
    }
    // A refresh already in progress belongs to the prior instance.
    await pendingSync
    pendingSync = sync()
    await pendingSync
  }).catch(() => {
    originStatus.textContent = 'Could not save the search instance.'
  }).finally(() => { button.disabled = false })
})

function isFreshSync(snapshot: Awaited<ReturnType<typeof readSettings>>) {
  if (!snapshot.accountId || snapshot.updatedAt <= 0) return false
  const age = Date.now() - snapshot.updatedAt
  return age >= 0 && age < SYNC_FRESH_MS
}

let pendingSync = reloadSettings().then(() => {
  originInput.value = settings.origin
  if (isFreshSync(settings)) {
    syncStatus.textContent = 'Account preferences synced'
    return
  }
  return sync()
})

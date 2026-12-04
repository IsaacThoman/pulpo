import { resolveBang } from './bang-resolver'
import { bypassBangRule, redirectedSearch } from './instance'
import { readSettings } from './storage'

async function redirect() {
  if (window.top !== window) return
  const settings = await readSettings()
  const search = redirectedSearch(location.hash, settings.origin)
  if (!search) throw new Error('Search instance changed.')
  const bang = resolveBang(search.searchParams.get('q') ?? '', settings.bangs)
  location.replace(bang?.url ?? bypassBangRule(search))
}

void redirect().catch(() => {
  document.querySelector('#status')!.textContent = 'Could not open this search. Try again from the Pulpo Search extension.'
})

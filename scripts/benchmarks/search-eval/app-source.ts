import { registerHooks } from 'node:module'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const engine = new URL('../../../apps/server/src/', import.meta.url).href
const client = new URL('../../../apps/search/src/', import.meta.url).href

// The CLI and native Node tests load the same app sources without a server or frontend build.
const resolver = registerHooks({
  resolve(specifier, context, nextResolve) {
    const parent = context.parentURL ?? ''
    if (parent.startsWith(engine) && specifier === '@pulpo/contracts/search') {
      return nextResolve(new URL('../../../packages/contracts/src/search.ts', import.meta.url).href, context)
    }
    if (specifier.startsWith('.') && (parent.startsWith(engine) || parent.startsWith(client))) {
      const tsPath = new URL(parent.startsWith(engine) ? specifier.replace(/\.js$/, '.ts') : specifier + '.ts', parent)
      if (tsPath.pathname.endsWith('.ts') && existsSync(fileURLToPath(tsPath))) {
        return nextResolve(tsPath.href, context)
      }
    }
    return nextResolve(specifier, context)
  },
})

async function loadSources() {
  try {
    return await Promise.all([
      import('../../../apps/server/src/search/engine/index.ts'),
      import('../../../apps/search/src/instant-answer.ts'),
      import('../../../apps/search/src/currency.ts'),
      import('../../../apps/search/src/use-clock.ts'),
      import('../../../apps/search/src/use-dictionary.ts'),
      import('../../../apps/search/src/places.ts'),
    ])
  } finally {
    resolver.deregister()
  }
}

export const [
  { createSearchOrchestrator, canonicalUrl, clusterNewsResults },
  { instantAnswer },
  { parseCurrencyQuery },
  { parseClockLocation },
  { parseDefineQuery },
  { placeIntent },
] = await loadSources()

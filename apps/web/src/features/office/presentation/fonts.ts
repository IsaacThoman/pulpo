import type { WebFont } from '@pulpo/office/presentation/render'

/**
 * Metric-compatible web fonts for slides (see `@pulpo/office/presentation/render` fonts for the
 * table and licences: Carlito, Gelasio, and Selawik are OFL-1.1; Caladea, Arimo, Tinos, and
 * Cousine are Apache-2.0). Each family's CSS is a separate chunk loaded the first time a deck
 * needs it, and the browser then fetches only the unicode ranges the text uses.
 */
const STYLESHEETS: Record<string, () => Promise<unknown>> = {
  Carlito: () => Promise.all([
    import('@fontsource/carlito/400.css'), import('@fontsource/carlito/700.css'),
    import('@fontsource/carlito/400-italic.css'), import('@fontsource/carlito/700-italic.css'),
  ]),
  Caladea: () => Promise.all([
    import('@fontsource/caladea/400.css'), import('@fontsource/caladea/700.css'),
    import('@fontsource/caladea/400-italic.css'), import('@fontsource/caladea/700-italic.css'),
  ]),
  Arimo: () => Promise.all([
    import('@fontsource/arimo/400.css'), import('@fontsource/arimo/700.css'),
    import('@fontsource/arimo/400-italic.css'), import('@fontsource/arimo/700-italic.css'),
  ]),
  Tinos: () => Promise.all([
    import('@fontsource/tinos/400.css'), import('@fontsource/tinos/700.css'),
    import('@fontsource/tinos/400-italic.css'), import('@fontsource/tinos/700-italic.css'),
  ]),
  Cousine: () => Promise.all([
    import('@fontsource/cousine/400.css'), import('@fontsource/cousine/700.css'),
    import('@fontsource/cousine/400-italic.css'), import('@fontsource/cousine/700-italic.css'),
  ]),
  Gelasio: () => Promise.all([
    import('@fontsource/gelasio/400.css'), import('@fontsource/gelasio/700.css'),
    import('@fontsource/gelasio/400-italic.css'), import('@fontsource/gelasio/700-italic.css'),
  ]),
  Selawik: () => Promise.all([import('@fontsource/selawik/400.css'), import('@fontsource/selawik/700.css')]),
}

const loading = new Map<string, Promise<void>>()

/** How long to wait for fonts before drawing with fallbacks (the slides redraw as fonts arrive). */
const FONT_TIMEOUT_MS = 3000

function loadFamily(family: string, sample: string): Promise<void> {
  const existing = loading.get(family)
  if (existing) return existing
  const stylesheet = STYLESHEETS[family]
  if (!stylesheet) return Promise.resolve()
  const promise = stylesheet()
    .then(() => {
      if (typeof document === 'undefined' || !document.fonts) return undefined
      return Promise.all(['400', '700'].map((weight) => document.fonts.load(`${weight} 16px "${family}"`, sample))).then(() => undefined)
    })
    .catch(() => {
      // A missing chunk (offline) leaves the generic fallback; try again next time.
      loading.delete(family)
    })
  loading.set(family, promise)
  return promise
}

/**
 * Loads the web fonts a deck needs. Resolves when they are ready, or after a short timeout so a
 * slow network does not hold up the first drawing.
 */
export async function loadSlideFonts(fonts: readonly WebFont[], sample = 'Aa'): Promise<void> {
  const all = Promise.all(fonts.map((font) => loadFamily(font.family, sample)))
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<void>((resolve) => { timer = setTimeout(resolve, FONT_TIMEOUT_MS) })
  await Promise.race([all.then(() => undefined), timeout])
  if (timer) clearTimeout(timer)
}

/** The families this app can load. */
export const LOADABLE_SLIDE_FONTS: readonly string[] = Object.keys(STYLESHEETS)

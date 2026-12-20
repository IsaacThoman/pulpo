let spanishUi: Record<string, string> | null = null
let pendingLoad: Promise<Record<string, string>> | null = null
let pendingCatalogLoad: Promise<Record<string, unknown>> | null = null

export function getSpanishUi(): Record<string, string> | null {
  return spanishUi
}

/** Dynamically loads the 216 KB Spanish UI dictionary only when Spanish is actually selected. */
export async function loadSpanishUi(): Promise<Record<string, string>> {
  if (spanishUi) return spanishUi
  pendingLoad ??= import('./locales/es-ES-ui').then((mod) => {
    spanishUi = mod.default
    return spanishUi
  }).catch((error: unknown) => {
    pendingLoad = null
    throw error
  })
  return pendingLoad
}

/** Dynamically loads the Spanish i18next translation catalog only when Spanish is selected. */
export async function loadSpanishCatalog(): Promise<Record<string, unknown>> {
  pendingCatalogLoad ??= import('./locales/es-ES').then((mod) => mod.default).catch((error: unknown) => {
    pendingCatalogLoad = null
    throw error
  })
  return pendingCatalogLoad
}

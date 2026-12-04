interface SearchServiceWorkerOptions {
  allowLocal?: boolean
}

let registration: Promise<ServiceWorkerRegistration | undefined> | undefined

export function registerSearchServiceWorker({ allowLocal = false }: SearchServiceWorkerOptions = {}) {
  if (typeof window === 'undefined' || !window.isSecureContext || !navigator.serviceWorker
    || import.meta.env.MODE === 'test') return

  const host = window.location.hostname
  const local = host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || /^127\./.test(host)
  if (!allowLocal && (import.meta.env.DEV || local)) return

  // Let updates activate after existing Search tabs close, without interrupting a search.
  registration ??= new Promise<void>(resolve => {
    if (document.readyState === 'complete') resolve()
    else window.addEventListener('load', () => resolve(), { once: true })
  }).then(() => navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' }))
    .catch(() => {
      registration = undefined
      return undefined
    })

  return registration
}

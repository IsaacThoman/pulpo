import { StrictMode, type ComponentType } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { I18nBridge } from './i18n/I18nBridge.tsx'
import { LocaleBoundary } from './i18n/LocaleBoundary.tsx'
import './i18n/index.ts'
import { AppErrorBoundary } from './components/AppErrorBoundary.tsx'
import { isDesktopRuntime } from './lib/runtime.ts'
import { installStaleBuildReload } from './lib/stale-build.ts'
import { useAuth } from './stores/auth.ts'

installStaleBuildReload()

const rootElement = document.getElementById('root')!

function renderApp(initialLandingPage?: ComponentType) {
  createRoot(rootElement).render(
    <StrictMode>
      <AppErrorBoundary>
        <I18nBridge />
        <LocaleBoundary><App initialLandingPage={initialLandingPage} /></LocaleBoundary>
      </AppErrorBoundary>
    </StrictMode>,
  )
}

// Keep pre-rendered landing markup visible while the lazy LandingPage chunk downloads
// so signed-out visitors on `/` never see a blank flash before hydration.
if (
  rootElement.hasChildNodes()
  && window.location.pathname === '/'
  && !useAuth.getState().user
  && !isDesktopRuntime()
) {
  void import('./pages/LandingPage.tsx').then(
    ({ LandingPage }) => renderApp(LandingPage),
    () => renderApp(),
  )
} else {
  renderApp()
}

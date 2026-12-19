import { lazy, Suspense, useEffect, type ComponentType } from 'react'
import { Navigate, Outlet, useLocation } from 'react-router-dom'
import { Loader2 } from 'lucide-react'
import { readSearchHandoff, SEARCH_HANDOFF_PATH, searchHandoffPath } from '@pulpo/contracts/search'
import { useAuth } from '@/stores/auth'
import { isDesktopRuntime } from '@/lib/runtime'

const LandingPage = lazy(() => import('@/pages/LandingPage').then((module) => ({ default: module.LandingPage })))

function searchHandoffReturn(pathname: string, hash: string): string | undefined {
  if (pathname !== SEARCH_HANDOFF_PATH) return undefined
  const handoff = readSearchHandoff(hash)
  return handoff && searchHandoffPath(handoff)
}

export function RequireAuth({ initialLandingPage }: { initialLandingPage?: ComponentType } = {}) {
  const user = useAuth((s) => s.user)
  const checkingSession = useAuth((s) => s.checkingSession)
  const bootstrap = useAuth((s) => s.bootstrap)
  const location = useLocation()

  useEffect(() => { void bootstrap() }, [bootstrap])

  // Visitors without a cached profile are almost always signed out, so the root shows the
  // landing page (matching the pre-rendered HTML) instead of a spinner while the session is checked.
  if (!user && location.pathname === '/' && !isDesktopRuntime()) {
    if (initialLandingPage) {
      const InitialLandingPage = initialLandingPage
      return <InitialLandingPage />
    }
    return <Suspense fallback={null}><LandingPage /></Suspense>
  }

  if (!user && checkingSession) {
    return <div className="flex h-dvh items-center justify-center"><Loader2 className="size-5 animate-spin text-muted-foreground" /></div>
  }

  if (!user) {
    const from = searchHandoffReturn(location.pathname, location.hash) ?? `${location.pathname}${location.search}`
    return <Navigate to="/login" replace state={{ from }} />
  }

  if (user.role === 'pending') {
    return <Navigate to="/pending" replace />
  }

  return <Outlet />
}

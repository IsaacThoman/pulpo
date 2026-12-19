import { lazy, Suspense, useEffect, type ComponentType, type ReactNode } from 'react'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import { RequireAuth } from '@/components/auth/RequireAuth'
import { RequireAdmin } from '@/components/auth/RequireAdmin'
import { AuthLayout } from '@/pages/auth/AuthLayout'
import { useAuth } from '@/stores/auth'
import { isDesktopRuntime } from '@/lib/runtime'
import { desktopStartupSurface } from '@/lib/desktop-startup'
import { ui } from '@/i18n/ui'
import { LocaleBoundary } from '@/i18n/LocaleBoundary'
import { ExternalRedirect } from '@/components/ExternalRedirect'
import { DOCS_URL } from '@/lib/links'
import { ownProfilePath } from '@/lib/profile'
import { SEARCH_HANDOFF_PATH } from '@pulpo/contracts/search'

const loadAuthenticatedShell = () => Promise.all([
  import('@/lib/query'),
  import('@/components/layout/AppLayout'),
]).then(([{ QueryProvider }, { AppLayout }]) => ({
  default: function AuthenticatedShell() {
    return <QueryProvider><AppLayout /></QueryProvider>
  },
}))
const loadChatPage = () => import('@/pages/ChatPage').then((module) => ({ default: module.ChatPage }))

const AuthenticatedShell = lazy(loadAuthenticatedShell)
const ChatPage = lazy(loadChatPage)
const DesktopInstancePage = lazy(() => import('@/components/desktop/DesktopInstancePage').then((module) => ({ default: module.DesktopInstancePage })))
const DesktopTitleBar = lazy(() => import('@/components/desktop/DesktopTitleBar').then((module) => ({ default: module.DesktopTitleBar })))

// Start session bootstrap and parallel chunk downloads immediately on client boot
// instead of waiting for post-mount effects or an AppLayout -> ChatPage waterfall.
if (typeof window !== 'undefined' && import.meta.env.MODE !== 'test') {
  void useAuth.getState().bootstrap()
  if (useAuth.getState().user) {
    void loadAuthenticatedShell()
    const path = window.location.pathname
    if (path === '/' || path.startsWith('/c/')) void loadChatPage()
  } else if (window.location.pathname === '/' && !isDesktopRuntime()) {
    void import('@/pages/LandingPage')
  }
}
const SearchHandoffPage = lazy(() => import('@/pages/SearchHandoffPage').then((module) => ({ default: module.SearchHandoffPage })))
const LeaderboardPage = lazy(() => import('@/pages/usage/LeaderboardPage').then((module) => ({ default: module.LeaderboardPage })))
const FriendsLeaderboardPage = lazy(() => import('@/pages/usage/LeaderboardPage').then((module) => ({ default: module.FriendsLeaderboardPage })))
const PeopleLayout = lazy(() => import('@/pages/PeopleLayout').then((module) => ({ default: module.PeopleLayout })))
const FriendsPage = lazy(() => import('@/pages/FriendsPage').then((module) => ({ default: module.FriendsPage })))
const ProfilePage = lazy(() => import('@/pages/ProfilePage').then((module) => ({ default: module.ProfilePage })))
const ApiKeysPage = lazy(() => import('@/pages/ApiKeysPage').then((module) => ({ default: module.ApiKeysPage })))
const FilesLayout = lazy(() => import('@/pages/files/FilesLayout').then((module) => ({ default: module.FilesLayout })))
const FilesPage = lazy(() => import('@/pages/files/FilesPage').then((module) => ({ default: module.FilesPage })))
const FileDocPage = lazy(() => import('@/pages/files/FileDocPage').then((module) => ({ default: module.FileDocPage })))
const AttachmentPage = lazy(() => import('@/pages/AttachmentPage').then((module) => ({ default: module.AttachmentPage })))
const TrashFolderPage = lazy(() => import('@/pages/files/FilesPage').then((module) => ({ default: module.TrashFolderPage })))
const BillingPage = lazy(() => import('@/pages/BillingPage').then((module) => ({ default: module.BillingPage })))
const AdminLayout = lazy(() => import('@/pages/admin/AdminLayout').then((module) => ({ default: module.AdminLayout })))
const AdminUsersPage = lazy(() => import('@/pages/admin/AdminUsersPage').then((module) => ({ default: module.AdminUsersPage })))
const AdminImageModelsPage = lazy(() => import('@/pages/admin/AdminImageModelsPage').then(module => ({ default: module.AdminImageModelsPage })))
const AdminSpeechModelsPage = lazy(() => import('@/pages/admin/AdminSpeechModelsPage').then(module => ({ default: module.AdminSpeechModelsPage })))
const AdminProvidersPage = lazy(() => import('@/pages/admin/AdminProvidersPage').then((module) => ({ default: module.AdminProvidersPage })))
const AdminLabsPage = lazy(() => import('@/pages/admin/AdminLabsPage').then((module) => ({ default: module.AdminLabsPage })))
const AdminIconsPage = lazy(() => import('@/pages/admin/AdminIconsPage').then((module) => ({ default: module.AdminIconsPage })))
const AdminModelsPage = lazy(() => import('@/pages/admin/AdminModelsPage').then((module) => ({ default: module.AdminModelsPage })))
const AdminUsagePage = lazy(() => import('@/pages/admin/AdminUsagePage').then((module) => ({ default: module.AdminUsagePage })))
const AdminUsageLayout = lazy(() => import('@/pages/admin/AdminUsageLayout').then((module) => ({ default: module.AdminUsageLayout })))
const AdminInsightsPage = lazy(() => import('@/pages/admin/AdminInsightsPage').then((module) => ({ default: module.AdminInsightsPage })))
const AdminSearchPage = lazy(() => import('@/pages/admin/AdminSearchPage').then((module) => ({ default: module.AdminSearchPage })))
const AdminWorkspacesPage = lazy(() => import('@/pages/admin/AdminWorkspacesPage').then((module) => ({ default: module.AdminWorkspacesPage })))
const AdminSettingsPage = lazy(() => import('@/pages/admin/settings/AdminSettingsPage').then((module) => ({ default: module.AdminSettingsPage })))
const AdminBillingPage = lazy(() => import('@/pages/admin/AdminBillingPage').then((module) => ({ default: module.AdminBillingPage })))
const AdminReportsPage = lazy(() => import('@/pages/admin/AdminReportsPage').then((module) => ({ default: module.AdminReportsPage })))
const AdminChatsPage = lazy(() => import('@/pages/admin/AdminChatsPage').then((module) => ({ default: module.AdminChatsPage })))
const AdminChatPage = lazy(() => import('@/pages/admin/AdminChatPage').then((module) => ({ default: module.AdminChatPage })))
const AccountDeletionPage = lazy(() => import('@/pages/auth/AccountDeletionPage').then((module) => ({ default: module.AccountDeletionPage })))
const LoginPage = lazy(() => import('@/pages/auth/LoginPage').then((module) => ({ default: module.LoginPage })))
const ConnectSearchPage = lazy(() => import('@/pages/auth/ConnectSearchPage').then((module) => ({ default: module.ConnectSearchPage })))
const LoginOptionsPage = lazy(() => import('@/pages/auth/LoginOptionsPage').then((module) => ({ default: module.LoginOptionsPage })))
const SetupPage = lazy(() => import('@/pages/auth/SetupPage').then((module) => ({ default: module.SetupPage })))
const SignupPage = lazy(() => import('@/pages/auth/SignupPage').then((module) => ({ default: module.SignupPage })))
const ForgotPasswordPage = lazy(() => import('@/pages/auth/ForgotPasswordPage').then((module) => ({ default: module.ForgotPasswordPage })))
const ResetPasswordPage = lazy(() => import('@/pages/auth/ResetPasswordPage').then((module) => ({ default: module.ResetPasswordPage })))
const PendingPage = lazy(() => import('@/pages/auth/PendingPage').then((module) => ({ default: module.PendingPage })))
const SharedChatPage = lazy(() => import('@/pages/SharedChatPage').then((module) => ({ default: module.SharedChatPage })))
const MobilePasskeyPage = lazy(() => import('@/pages/MobilePasskeyPage').then((module) => ({ default: module.MobilePasskeyPage })))
const BillingHandoffPage = lazy(() => import('@/pages/BillingHandoffPage').then((module) => ({ default: module.BillingHandoffPage })))
const MobilePasskeyEnrollmentPage = lazy(() => import('@/pages/MobilePasskeyPage').then((module) => ({ default: module.MobilePasskeyEnrollmentPage })))

function RequireBilling({ children }: { children: ReactNode }) {
  const checkingSession = useAuth((state) => state.checkingSession)
  const billingEnabled = useAuth((state) => state.billingEnabled)
  const username = useAuth((state) => state.user?.username)

  if (checkingSession) {
    return <div className="grid min-h-[50vh] place-items-center text-sm text-muted-foreground">{ui("Loading billing…")}</div>
  }

  return billingEnabled ? children : <Navigate to={ownProfilePath(username)} replace />
}

/** Usage moved into the signed-in user's profile; `/usage` stays as a link to it. */
function OwnProfileRedirect() {
  const username = useAuth((state) => state.user?.username)
  return <Navigate to={username ? `/${username}` : '/'} replace />
}

function LocalizedRoute({ children }: { children: ReactNode }) {
  return <LocaleBoundary>{children}</LocaleBoundary>
}

export default function App({ initialLandingPage }: { initialLandingPage?: ComponentType } = {}) {
  const bootstrap = useAuth((state) => state.bootstrap)
  const checkingSession = useAuth((state) => state.checkingSession)
  const instanceReady = useAuth((state) => state.instanceReady)
  const user = useAuth((state) => state.user)
  const userId = user?.id
  useEffect(() => { void bootstrap() }, [bootstrap])
  useEffect(() => {
    if (checkingSession || !instanceReady || !userId) return
    let active = true
    const refresh = () => {
      if (document.visibilityState !== 'visible') return
      void import('@/lib/instance-features').then(({ refreshInstanceFeatures }) => {
        if (active && document.visibilityState === 'visible') void refreshInstanceFeatures()
      })
    }
    refresh()
    window.addEventListener('focus', refresh)
    window.addEventListener('online', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      active = false
      window.removeEventListener('focus', refresh)
      window.removeEventListener('online', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [checkingSession, instanceReady, userId])

  const desktop = isDesktopRuntime()
  const startupSurface = desktopStartupSurface({
    desktop,
    hasCachedUser: Boolean(user),
    checkingSession,
    instanceReady,
  })

  return (
    <BrowserRouter>
      <div className="desktop-shell h-full">
      {desktop && <Suspense fallback={null}><DesktopTitleBar /></Suspense>}
      {startupSurface !== 'app' ? (
        startupSurface === 'connecting'
          ? <div className="grid h-full place-items-center text-sm text-muted-foreground">{ui("Connecting to Pulpo…")}</div>
          : <Suspense fallback={<div className="grid h-full place-items-center text-sm text-muted-foreground">{ui("Loading Pulpo…")}</div>}><DesktopInstancePage /></Suspense>
      ) : <Suspense fallback={<div className="grid min-h-dvh place-items-center text-sm text-muted-foreground">{ui("Loading Pulpo…")}</div>}>
        <Routes>
        <Route element={<LocalizedRoute><AuthLayout /></LocalizedRoute>}>
          <Route path="setup" element={<LocalizedRoute><SetupPage /></LocalizedRoute>} />
          <Route path="account-deletion" element={<LocalizedRoute><AccountDeletionPage /></LocalizedRoute>} />
          <Route path="login" element={<LocalizedRoute><LoginPage /></LocalizedRoute>} />
          <Route path="connect/search" element={<LocalizedRoute><ConnectSearchPage /></LocalizedRoute>} />
          <Route path="login/options" element={<LocalizedRoute><LoginOptionsPage /></LocalizedRoute>} />
          <Route path="signup" element={<LocalizedRoute><SignupPage /></LocalizedRoute>} />
          <Route path="forgot-password" element={<LocalizedRoute><ForgotPasswordPage /></LocalizedRoute>} />
          <Route path="reset-password" element={<LocalizedRoute><ResetPasswordPage /></LocalizedRoute>} />
        </Route>
        <Route path="pending" element={<LocalizedRoute><PendingPage /></LocalizedRoute>} />
        <Route path="share/:token" element={<LocalizedRoute><SharedChatPage /></LocalizedRoute>} />
        <Route path="privacy" element={<ExternalRedirect to={`${DOCS_URL}/privacy`} />} />
        <Route path="support" element={<ExternalRedirect to={`${DOCS_URL}/support`} />} />
        <Route path="mobile/passkey" element={<LocalizedRoute><MobilePasskeyPage /></LocalizedRoute>} />
        <Route path="mobile/passkey/enroll" element={<LocalizedRoute><MobilePasskeyEnrollmentPage /></LocalizedRoute>} />
        <Route path="billing/handoff" element={<LocalizedRoute><BillingHandoffPage /></LocalizedRoute>} />

        <Route element={<RequireAuth initialLandingPage={initialLandingPage} />}>
          <Route element={<LocalizedRoute><AuthenticatedShell /></LocalizedRoute>}>
            <Route index element={<LocalizedRoute><ChatPage /></LocalizedRoute>} />
            <Route path={SEARCH_HANDOFF_PATH} element={<LocalizedRoute><SearchHandoffPage /></LocalizedRoute>} />
            <Route path="c/:chatId" element={<LocalizedRoute><ChatPage /></LocalizedRoute>} />
            <Route path="usage">
              <Route index element={<OwnProfileRedirect />} />
              <Route path="friends" element={<Navigate to="/friends/leaderboard" replace />} />
              <Route path="pool" element={<Navigate to="/friends/leaderboard?scope=pool" replace />} />
              <Route path="leaderboard" element={<Navigate to="/friends/leaderboard" replace />} />
            </Route>
            {/* Files views share a strip of tabs, which stays mounted while moving between them. */}
            <Route element={<LocalizedRoute><FilesLayout /></LocalizedRoute>}>
              <Route path="files" element={<LocalizedRoute><FilesPage /></LocalizedRoute>} />
              <Route path="files/f/:folderId" element={<LocalizedRoute><FilesPage /></LocalizedRoute>} />
              <Route path="files/trash" element={<LocalizedRoute><TrashFolderPage /></LocalizedRoute>} />
              <Route path="files/trash/f/:folderId" element={<LocalizedRoute><TrashFolderPage /></LocalizedRoute>} />
              <Route path="files/d/:docId" element={<LocalizedRoute><FileDocPage /></LocalizedRoute>} />
            </Route>
            <Route path="attachments/:attachmentId" element={<LocalizedRoute><AttachmentPage /></LocalizedRoute>} />
            <Route path="friends" element={<LocalizedRoute><PeopleLayout /></LocalizedRoute>}>
              <Route index element={<LocalizedRoute><FriendsPage /></LocalizedRoute>} />
              <Route path="leaderboard" element={<LocalizedRoute><FriendsLeaderboardPage /></LocalizedRoute>} />
              <Route path="pool" element={<Navigate to="/friends" replace />} />
            </Route>
            <Route path="api-keys" element={<LocalizedRoute><ApiKeysPage /></LocalizedRoute>} />
            <Route path="billing" element={<LocalizedRoute><RequireBilling><BillingPage /></RequireBilling></LocalizedRoute>} />
            <Route element={<RequireAdmin />}>
              <Route path="admin" element={<LocalizedRoute><AdminLayout /></LocalizedRoute>}>
                <Route index element={<Navigate to="users" replace />} />
                <Route path="users" element={<LocalizedRoute><AdminUsersPage /></LocalizedRoute>} />
                <Route path="chats" element={<LocalizedRoute><AdminChatsPage /></LocalizedRoute>} />
                <Route path="chats/:chatId" element={<LocalizedRoute><AdminChatPage /></LocalizedRoute>} />
                <Route path="reports" element={<LocalizedRoute><AdminReportsPage /></LocalizedRoute>} />
                <Route path="image-models" element={<LocalizedRoute><AdminImageModelsPage /></LocalizedRoute>} />
                <Route path="speech-models" element={<LocalizedRoute><AdminSpeechModelsPage /></LocalizedRoute>} />
                <Route path="providers" element={<LocalizedRoute><AdminProvidersPage /></LocalizedRoute>} />
                <Route path="labs" element={<LocalizedRoute><AdminLabsPage /></LocalizedRoute>} />
                <Route path="icons" element={<LocalizedRoute><AdminIconsPage /></LocalizedRoute>} />
                <Route path="models" element={<LocalizedRoute><AdminModelsPage /></LocalizedRoute>} />
                <Route path="usage" element={<LocalizedRoute><AdminUsageLayout /></LocalizedRoute>}>
                  <Route index element={<LocalizedRoute><LeaderboardPage scope="instance" /></LocalizedRoute>} />
                  <Route path="requests" element={<LocalizedRoute><AdminUsagePage /></LocalizedRoute>} />
                  <Route path="insights" element={<LocalizedRoute><AdminInsightsPage /></LocalizedRoute>} />
                  <Route path="search" element={<LocalizedRoute><AdminSearchPage /></LocalizedRoute>} />
                  <Route path="workspaces" element={<LocalizedRoute><AdminWorkspacesPage /></LocalizedRoute>} />
                </Route>
                <Route path="billing" element={<LocalizedRoute><RequireBilling><AdminBillingPage /></RequireBilling></LocalizedRoute>} />
                <Route path="settings" element={<LocalizedRoute><AdminSettingsPage /></LocalizedRoute>} />
              </Route>
            </Route>
            <Route path=":username" element={<LocalizedRoute><ProfilePage /></LocalizedRoute>} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Route>
        </Routes>
      </Suspense>}
      </div>
    </BrowserRouter>
  )
}

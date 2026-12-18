import type { ReactNode } from 'react'

// Metro selects TapFocusGuard.android.tsx on Android, where a tap would focus selectable text.
export function TapFocusGuard({ children }: { children: ReactNode }) {
  return children
}

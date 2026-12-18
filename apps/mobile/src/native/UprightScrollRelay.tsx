import type { ReactNode } from 'react'

// Metro selects UprightScrollRelay.android.tsx on Android, whose inverted lists are flipped views.
export function UprightScrollRelay({ children }: { children: ReactNode }) {
  return children
}

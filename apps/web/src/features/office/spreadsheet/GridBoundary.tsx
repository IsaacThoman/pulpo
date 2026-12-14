import { Component, lazy, type ReactNode } from 'react'

// Render failures in the lazy grid or its overlays must not replace the entire app.
export class GridBoundary extends Component<{ children: ReactNode; onFatal: (error: unknown) => void }, { failed: boolean; retries: number }> {
  state = { failed: false, retries: 0 }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  componentDidCatch(error: unknown) {
    if (this.state.retries >= 2) this.props.onFatal(error)
    else this.setState(({ retries }) => ({ failed: false, retries: retries + 1 }))
  }

  render() {
    return this.state.failed ? null : this.props.children
  }
}

export const SheetSurface = lazy(() => import('./univer/SheetSurface'))
// Load chart editing controls on demand.
export const ChartDialog = lazy(() => import('./charts/ChartDialog').then((module) => ({ default: module.ChartDialog })))

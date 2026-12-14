import type { Transition } from '@pulpo/office/presentation'

export interface TransitionPlan {
  incoming: Keyframe[]
  outgoing?: Keyframe[]
  /** Whether the outgoing slide stays on top (it moves off and uncovers the new one). */
  outgoingOnTop?: boolean
  duration: number
}

const offsets: Record<string, [string, string]> = {
  // Where a slide comes in from, for each `dir`: "l" moves leftwards, so it enters from the right.
  l: ['100%', '0'],
  r: ['-100%', '0'],
  u: ['0', '100%'],
  d: ['0', '-100%'],
}

function translate([x, y]: [string, string], sign = 1): string {
  const flip = (value: string) => (value === '0' ? '0' : sign < 0 ? (value.startsWith('-') ? value.slice(1) : `-${value}`) : value)
  return `translate(${flip(x)}, ${flip(y)})`
}

/** How long a transition plays, in milliseconds. */
export function transitionDuration(transition: Transition | undefined): number {
  if (!transition) return 0
  if (transition.durationMs !== undefined) return Math.max(0, Math.min(10_000, transition.durationMs))
  return transition.speed === 'slow' ? 1000 : transition.speed === 'fast' ? 500 : 700
}

/**
 * Keyframes for moving to a slide with `transition` (the incoming slide's own transition, as in
 * PowerPoint). Push, wipe, cover, split, and zoom play as themselves; other effects play as a fade;
 * cut and none are immediate. Null when there is nothing to animate.
 */
export function planTransition(transition: Transition | undefined, reducedMotion = false): TransitionPlan | null {
  const type = transition?.type
  if (!transition || !type || type === 'none' || type === 'cut') return null
  const duration = transitionDuration(transition)
  if (duration <= 0) return null
  if (reducedMotion) return { incoming: [{ opacity: 0 }, { opacity: 1 }], duration: Math.min(duration, 300) }
  const dir = offsets[transition.options?.dir ?? 'l'] ?? offsets.l!
  switch (type) {
    case 'push':
      return {
        incoming: [{ transform: translate(dir) }, { transform: 'translate(0, 0)' }],
        outgoing: [{ transform: 'translate(0, 0)' }, { transform: translate(dir, -1) }],
        duration,
      }
    case 'cover':
      return { incoming: [{ transform: translate(dir) }, { transform: 'translate(0, 0)' }], duration }
    case 'pull':
    case 'uncover':
      return { incoming: [{ opacity: 1 }, { opacity: 1 }], outgoing: [{ transform: 'translate(0, 0)' }, { transform: translate(dir, -1) }], outgoingOnTop: true, duration }
    case 'wipe': {
      const from = { l: 'inset(0 0 0 100%)', r: 'inset(0 100% 0 0)', u: 'inset(100% 0 0 0)', d: 'inset(0 0 100% 0)' }[transition.options?.dir ?? 'l'] ?? 'inset(0 0 0 100%)'
      return { incoming: [{ clipPath: from }, { clipPath: 'inset(0 0 0 0)' }], duration }
    }
    case 'split':
      return { incoming: [{ clipPath: transition.options?.orient === 'horz' ? 'inset(50% 0 50% 0)' : 'inset(0 50% 0 50%)' }, { clipPath: 'inset(0 0 0 0)' }], duration }
    case 'zoom':
      return { incoming: [{ opacity: 0, transform: 'scale(0.6)' }, { opacity: 1, transform: 'scale(1)' }], duration }
    default:
      return { incoming: [{ opacity: 0 }, { opacity: 1 }], duration }
  }
}

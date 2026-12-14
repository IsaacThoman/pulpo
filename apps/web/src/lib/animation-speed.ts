import {
  ANIMATION_SPEED_MAX,
  ANIMATION_SPEED_MIN,
  DEFAULT_ANIMATION_SPEED,
} from '@pulpo/contracts'

export { ANIMATION_SPEED_MAX, ANIMATION_SPEED_MIN, DEFAULT_ANIMATION_SPEED }
export const DEFAULT_CHART_ANIMATION_DURATION_MS = 400

let currentSpeed = DEFAULT_ANIMATION_SPEED
let controllerStarted = false
let observersAttached = false
let documentUpdateFrame: number | null = null
let mutationObserver: MutationObserver | null = null

export function normalizeAnimationSpeed(value: unknown): number {
  return typeof value === 'number'
    && Number.isFinite(value)
    && value >= ANIMATION_SPEED_MIN
    && value <= ANIMATION_SPEED_MAX
    ? value
    : DEFAULT_ANIMATION_SPEED
}

export function clampAnimationSpeed(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_ANIMATION_SPEED
  return Math.min(ANIMATION_SPEED_MAX, Math.max(ANIMATION_SPEED_MIN, value))
}

export function scaledAnimationDuration(durationMs: number, speed: unknown): number {
  return durationMs / normalizeAnimationSpeed(speed)
}

function updateAnimations(animations: Animation[]): void {
  for (const animation of animations) {
    if (animation.playbackRate === currentSpeed) continue
    try {
      animation.updatePlaybackRate(currentSpeed)
    } catch {
      animation.playbackRate = currentSpeed
    }
  }
}

// Start events and DOM mutations arrive by the hundreds in one frame (theme switches,
// streaming updates), and per-target getAnimations() calls are expensive. Retime once per frame.
function scheduleDocumentUpdate(): void {
  if (documentUpdateFrame !== null) return
  if (typeof requestAnimationFrame !== 'function' || typeof document === 'undefined' || typeof document.getAnimations !== 'function') return
  documentUpdateFrame = requestAnimationFrame(() => {
    documentUpdateFrame = null
    updateAnimations(document.getAnimations())
  })
}

function detachObservers(): void {
  if (!observersAttached) return
  observersAttached = false
  if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
    document.removeEventListener('animationstart', scheduleDocumentUpdate, true)
    document.removeEventListener('transitionrun', scheduleDocumentUpdate, true)
  }
  mutationObserver?.disconnect()
  mutationObserver = null
  if (documentUpdateFrame !== null && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(documentUpdateFrame)
    documentUpdateFrame = null
  }
}

function attachObservers(): void {
  if (observersAttached
    || typeof document === 'undefined'
    || typeof document.addEventListener !== 'function') return
  observersAttached = true

  if (typeof document.getAnimations === 'function' && typeof requestAnimationFrame === 'function') {
    document.addEventListener('animationstart', scheduleDocumentUpdate, true)
    document.addEventListener('transitionrun', scheduleDocumentUpdate, true)
  }

  if (typeof MutationObserver === 'undefined' || !document.documentElement) return
  mutationObserver = new MutationObserver(() => {
    scheduleDocumentUpdate()
  })
  mutationObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: [
      'class',
      'style',
      'data-state',
      'data-side',
      'data-align',
      'data-visible',
      'data-collapsed',
      'data-animation-active',
      'data-desktop-temporary-chat',
    ],
    childList: true,
    subtree: true,
  })
}

function syncObservers(): void {
  if (!controllerStarted) return
  if (currentSpeed === DEFAULT_ANIMATION_SPEED) detachObservers()
  else attachObservers()
}

export function applyAnimationSpeed(value: unknown): number {
  const previousSpeed = currentSpeed
  currentSpeed = normalizeAnimationSpeed(value)
  syncObservers()
  if ((previousSpeed !== currentSpeed || currentSpeed !== DEFAULT_ANIMATION_SPEED)
    && typeof document !== 'undefined'
    && typeof document.getAnimations === 'function') {
    updateAnimations(document.getAnimations())
  }
  return currentSpeed
}

export function startAnimationSpeedController(initialSpeed: unknown): void {
  controllerStarted = true
  applyAnimationSpeed(initialSpeed)
}

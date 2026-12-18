type FrameScheduler = (listener: () => void) => number
type FrameCanceller = (frame: number) => void

type ComposerAutoFocusDependencies = {
  cancelFrame: FrameCanceller
  focus: () => void
  scheduleFrame: FrameScheduler
}

export type ComposerFocusTarget = 'composer' | 'content'

type ComposerFocusTransitionDependencies = ComposerAutoFocusDependencies & {
  blur: () => void
  dismissKeyboard: () => void
  target: ComposerFocusTarget
}

/**
 * Where focus goes when an existing chat opens. On a touch screen the transcript stays clear of the
 * keyboard; with a hardware keyboard there is none to cover it, so the composer is ready to type in.
 */
export function existingChatFocusTarget(hardwareKeyboard: boolean): ComposerFocusTarget {
  return hardwareKeyboard ? 'composer' : 'content'
}

/**
 * Focus after two native frames so the keyboard provider and chat keyboard
 * handlers are attached before iOS begins presenting the keyboard.
 */
export function startComposerAutoFocus({
  cancelFrame,
  focus,
  scheduleFrame,
}: ComposerAutoFocusDependencies): () => void {
  let active = true
  let focusFrame: number | null = null
  const mountFrame = scheduleFrame(() => {
    if (!active) return
    focusFrame = scheduleFrame(() => {
      if (active) focus()
    })
  })

  return () => {
    active = false
    cancelFrame(mountFrame)
    if (focusFrame !== null) cancelFrame(focusFrame)
  }
}

/**
 * Apply the focus intent that accompanied a chat navigation. Existing chats
 * leave the transcript active without a keyboard. New chats focus after two
 * layout frames; callers must hand keyboard layout back before requesting focus,
 * rather than waiting for the drawer animation's completion.
 */
export function startComposerFocusTransition({
  blur,
  cancelFrame,
  dismissKeyboard,
  focus,
  scheduleFrame,
  target,
}: ComposerFocusTransitionDependencies): () => void {
  if (target === 'content') {
    blur()
    dismissKeyboard()
    return () => undefined
  }

  return startComposerAutoFocus({ cancelFrame, focus, scheduleFrame })
}

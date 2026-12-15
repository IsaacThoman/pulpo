import { requireOptionalNativeModule } from 'expo-modules-core'

const native = requireOptionalNativeModule<{ getLongPressTimeout(): number }>('PulpoShortcuts')

/**
 * How long a press is held before it counts as a long press: the system's touch & hold delay, which
 * the accessibility settings can lengthen, as text selection and links in messages already use.
 * `fallback` milliseconds only without the native module.
 */
export function longPressDuration(fallback: number): number {
  return native?.getLongPressTimeout() ?? fallback
}

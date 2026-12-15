import { useIsFocused } from '@react-navigation/native'
import { useEffect } from 'react'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useSnackbarBottomInset } from '../../../platform/snackbar'

/**
 * On Android the app-wide Material snackbar shows Files toasts (see `useFilesToasts`), so this
 * only keeps it above the screen's bottom bar while that screen is in front.
 */
export function FilesToastHost({ bottomOffset = 0 }: { bottomOffset?: number; glass?: boolean }) {
  const insets = useSafeAreaInsets()
  const report = useSnackbarBottomInset(useIsFocused())
  useEffect(() => { report(insets.bottom + bottomOffset) }, [bottomOffset, insets.bottom, report])
  return null
}

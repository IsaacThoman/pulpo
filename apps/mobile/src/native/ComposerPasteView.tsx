import { requireNativeViewManager } from 'expo-modules-core'
import { useRef, type ReactNode } from 'react'
import { Platform, type StyleProp, type ViewProps, type ViewStyle } from 'react-native'
import type { PastedFiles } from '../features/chat/pastedFileAttachments'

type NativePasteFiles = Partial<PastedFiles> & { id?: string }

const NativeComposerPasteView = Platform.OS === 'ios' || Platform.OS === 'android' ? requireNativeViewManager<ViewProps & {
  onPasteStart: (event: { nativeEvent: { id?: string } }) => void
  onPasteFiles: (event: { nativeEvent: NativePasteFiles }) => void
  onSubmitKey?: () => void
  sendWithEnter?: boolean
  maxAttachmentBytes?: number
}>('PulpoFileClipboard', 'ComposerPasteView') : null

/**
 * Lets the text input inside it take pasted images and files, which native text
 * inputs otherwise refuse to paste. On Android that includes what the keyboard
 * inserts (GIFs, stickers, its clipboard strip) and what is dropped from another
 * window. Elsewhere it renders the input unchanged.
 *
 * Saving pasted files takes a moment, and the composer may show another draft
 * by then, so `pasteContext` is read as the paste starts and handed back with
 * its files.
 *
 * Android only: `onSubmitKey` is called for Ctrl+Enter on a hardware keyboard,
 * and for Enter while `sendWithEnter` is on (the default); Enter then no longer
 * starts a new line, which Shift+Enter still does.
 */
export function ComposerPasteView<Context>({ children, onPasteFiles, onSubmitKey, sendWithEnter = true, maxAttachmentBytes, pasteContext, style }: {
  children: ReactNode
  onPasteFiles: (pasted: PastedFiles, context: Context) => void
  onSubmitKey?: () => void
  sendWithEnter?: boolean
  maxAttachmentBytes?: number
  pasteContext: () => Context
  style?: StyleProp<ViewStyle>
}) {
  const pending = useRef(new Map<string, Context>())
  if (!NativeComposerPasteView) return children
  return (
    <NativeComposerPasteView
      style={style}
      onPasteStart={({ nativeEvent }) => {
        if (nativeEvent.id) pending.current.set(nativeEvent.id, pasteContext())
      }}
      onPasteFiles={({ nativeEvent }) => {
        const { id } = nativeEvent
        if (!id || !pending.current.has(id)) return
        const context = pending.current.get(id) as Context
        pending.current.delete(id)
        const pasted: PastedFiles = {
          files: nativeEvent.files ?? [],
          failed: nativeEvent.failed ?? 0,
          ...(nativeEvent.errors?.length ? { errors: nativeEvent.errors } : {}),
        }
        onPasteFiles(pasted, context)
      }}
      onSubmitKey={onSubmitKey}
      {...(Platform.OS === 'android' && {
        sendWithEnter,
        ...(maxAttachmentBytes !== undefined ? { maxAttachmentBytes } : {}),
      })}
    >
      {children}
    </NativeComposerPasteView>
  )
}

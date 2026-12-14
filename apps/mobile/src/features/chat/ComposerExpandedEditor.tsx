import { useEffect, useMemo, useRef } from 'react'
import { StyleSheet, TextInput } from 'react-native'
import { MaterialDialog } from '../../platform/MaterialUI'
import { materialSelectionColors } from '../../platform/selectionColors'
import { useAppTheme } from '../../theme'
import { useComposerInputText, type ComposerInputStore } from './composerInputStore'
import type { ComposerSelection } from './composerSelection'

/**
 * A full-screen page (a dialog on larger windows) for reading and editing a long draft (Android). It edits the composer's own
 * store, so the composer shows the same text, and hands back where the cursor was on close.
 */
export function ComposerExpandedEditor({ inputStore, editable, placeholder, maxFontSizeMultiplier, onChangeText, onFocus, onBlur, onClose }: {
  inputStore: ComposerInputStore
  editable: boolean
  placeholder: string
  maxFontSizeMultiplier: number
  onChangeText: (value: string) => void
  onFocus: () => void
  onBlur: () => void
  onClose: (selection: ComposerSelection) => void
}) {
  const theme = useAppTheme()
  const text = useComposerInputText(inputStore)
  const selectionColors = useMemo(() => materialSelectionColors(theme.accent), [theme.accent])
  const inputRef = useRef<TextInput>(null)
  const selection = useRef(inputStore.selectionRef.current)
  useEffect(() => {
    // Continue where the composer's cursor was.
    const { start, end } = selection.current
    inputRef.current?.setSelection(start, end)
  }, [])
  return <MaterialDialog visible fullScreen="compact" title="Message" onClose={() => onClose(selection.current)}>
    <TextInput
      ref={inputRef}
      accessibilityLabel="Message"
      autoFocus
      multiline
      disableFullscreenUI
      editable={editable}
      maxLength={1_000_000}
      maxFontSizeMultiplier={maxFontSizeMultiplier}
      value={text}
      onChangeText={onChangeText}
      onFocus={onFocus}
      onBlur={onBlur}
      onSelectionChange={(event) => { selection.current = event.nativeEvent.selection }}
      placeholder={placeholder}
      placeholderTextColor={theme.secondary}
      cursorColor={selectionColors?.cursor}
      selectionColor={selectionColors?.highlight}
      selectionHandleColor={selectionColors?.handle}
      textAlignVertical="top"
      style={[styles.input, { color: theme.text }]}
    />
  </MaterialDialog>
}

const styles = StyleSheet.create({
  input: { flex: 1, fontSize: 16, lineHeight: 22, paddingHorizontal: 0, paddingTop: 8, paddingBottom: 8 },
})

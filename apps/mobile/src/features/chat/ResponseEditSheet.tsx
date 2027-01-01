import { useRef, useState } from 'react'
import { ActivityIndicator, Modal, StyleSheet, Text, TextInput, View } from 'react-native'
import { KeyboardAvoidingView } from 'react-native-keyboard-controller'
import { SafeAreaView } from 'react-native-safe-area-context'
import { AppPressable } from '../../platform/AppPressable'
import { useAppTheme } from '../../theme'

interface Props {
  initialText: string
  onSave: (text: string) => Promise<boolean>
  onClose: () => void
}

/** iOS Alert.prompt replaces line breaks with spaces, even in untouched Markdown. */
export function ResponseEditSheet({ initialText, onSave, onClose }: Props) {
  const theme = useAppTheme()
  const [draft, setDraft] = useState(initialText)
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const inFlight = useRef(false)
  const content = draft.trim()
  const canSave = Boolean(content) && content !== initialText.trim() && !saving
  const cancel = () => {
    if (!inFlight.current) onClose()
  }
  const save = async () => {
    if (!canSave || inFlight.current) return
    inFlight.current = true
    setSaving(true)
    setFailed(false)
    try {
      if (await onSave(content)) onClose()
      else setFailed(true)
    } catch {
      setFailed(true)
    } finally {
      inFlight.current = false
      setSaving(false)
    }
  }

  return (
    <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={cancel}>
      <SafeAreaView
        onAccessibilityEscape={cancel}
        edges={['bottom', 'left', 'right']}
        style={[styles.flex, { backgroundColor: theme.elevated }]}
      >
        {/* Measure the sheet in window coordinates so the last line clears the keyboard. */}
        <KeyboardAvoidingView style={styles.flex} behavior="padding" automaticOffset keyboardVerticalOffset={10}>
          <View style={[styles.header, { borderBottomColor: theme.separator }]}>
            <AppPressable accessibilityRole="button" disabled={saving} onPress={cancel} style={styles.action}>
              <Text style={[styles.button, { color: saving ? theme.tertiary : theme.blue }]}>Cancel</Text>
            </AppPressable>
            <Text accessibilityRole="header" numberOfLines={1} style={[styles.title, { color: theme.text }]}>Edit response</Text>
            <AppPressable
              accessibilityRole="button"
              accessibilityLabel="Save"
              accessibilityState={{ busy: saving, disabled: !canSave }}
              disabled={!canSave}
              onPress={save}
              style={[styles.action, styles.trailing]}
            >
              {saving ? <ActivityIndicator color={theme.blue} /> : (
                <Text style={[styles.button, styles.save, { color: canSave ? theme.blue : theme.tertiary }]}>Save</Text>
              )}
            </AppPressable>
          </View>
          <Text accessibilityRole={failed ? 'alert' : undefined} style={[styles.hint, { color: failed ? theme.red : theme.secondary }]}>
            {failed ? 'Changes weren’t saved. Tap Save to try again.' : 'Saving creates a new version of this response.'}
          </Text>
          <TextInput
            accessibilityLabel="Response text"
            autoFocus
            autoCapitalize="none"
            autoCorrect={false}
            spellCheck={false}
            multiline
            submitBehavior="newline"
            maxLength={1_000_000}
            editable={!saving}
            value={draft}
            onChangeText={(text) => { setDraft(text); setFailed(false) }}
            style={[styles.input, { color: theme.text }]}
          />
        </KeyboardAvoidingView>
      </SafeAreaView>
    </Modal>
  )
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center', minHeight: 56, paddingHorizontal: 16, borderBottomWidth: StyleSheet.hairlineWidth },
  title: { flex: 1, textAlign: 'center', fontSize: 17, fontWeight: '600' },
  action: { minWidth: 70, minHeight: 44, justifyContent: 'center', alignItems: 'flex-start' },
  trailing: { alignItems: 'flex-end' },
  button: { fontSize: 17 },
  save: { fontWeight: '600' },
  hint: { fontSize: 14, paddingHorizontal: 18, paddingTop: 14, paddingBottom: 8 },
  input: { flex: 1, fontSize: 17, lineHeight: 24, paddingHorizontal: 18, paddingVertical: 8 },
})

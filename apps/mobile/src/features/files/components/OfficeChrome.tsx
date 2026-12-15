import * as Picker from 'expo-image-picker'
import { useEffect, useRef, useState, type RefObject } from 'react'
import { Alert, Image, KeyboardAvoidingView, Modal, Platform, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { AppPressable } from '../../../platform/AppPressable'
import { promptText } from '../../../platform/materialActions'
import { SymbolView } from '../../../platform/SymbolView'
import { useAppTheme } from '../../../theme'
import { filesErrorMessage } from '../display'
import { uploadEditorImage } from '../editor/assets'
import type { DocEditorHandle } from '../editor/DocEditorView'
import type { CommandArgs, KindState, NamedItem } from '../editor/protocol'
import { toolbarItems, type Panel } from '../editor/toolbar'

type EditorRef = RefObject<DocEditorHandle | null>
type Book = Extract<KindState, { kind: 'spreadsheet' }>
const titles: Record<Panel, string> = {
  format: 'Format', insert: 'Insert', comments: 'Comments', find: 'Find and replace', notes: 'Speaker notes',
  layout: 'New slide', color: 'Text color', fill: 'Cell fill', highlight: 'Highlight', tabColor: 'Tab color',
  fontSize: 'Font size', sheet: 'Sheet options', slides: 'Slide options',
}
const colors = ['#111827', '#64748B', '#FFFFFF', '#DC2626', '#EA580C', '#FACC15', '#16A34A', '#0D9488', '#2563EB', '#7C3AED', '#DB2777', '#FBCFE8']
const sizes = ['8', '10', '11', '12', '14', '16', '18', '20', '24', '28', '32', '36', '48', '60', '72']

function Tool({ icon, label, onPress, active, disabled }: { icon: string; label: string; onPress(): void; active?: boolean; disabled?: boolean }) {
  const theme = useAppTheme()
  return <AppPressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected: active, disabled }} disabled={disabled} onPress={onPress}
    style={({ pressed }) => [styles.tool, { opacity: disabled ? 0.32 : pressed ? 0.5 : 1, backgroundColor: active ? theme.fillStrong : 'transparent' }]}>
    <SymbolView name={icon as never} size={20} tintColor={active ? theme.blue : theme.text} />
  </AppPressable>
}

/** Pin a formula draft to the cell where typing started, even if a tap also changes selection. */
function FormulaBar({ state, editor }: { state: Book; editor: EditorRef }) {
  const theme = useAppTheme()
  const field = useRef<TextInput>(null)
  const [draft, setDraft] = useState<CommandArgs>()
  const editing = useRef<CommandArgs | undefined>(undefined)
  const change = (value: string) => {
    const next = { ...(editing.current ?? { row: state.row, col: state.col, id: state.sheetId }), value }
    editing.current = next
    setDraft(next)
  }
  const finish = (save: boolean) => {
    const pending = editing.current
    editing.current = undefined
    setDraft(undefined)
    if (pending && pending.value?.trim() !== '=' && save && state.editable) editor.current?.command('cell', pending)
    field.current?.blur()
  }
  return <View style={[styles.row, styles.border, { borderColor: theme.separator }]}>
    <AppPressable accessibilityRole="button" accessibilityLabel={'Go to cell, ' + state.address} onPress={() => promptText({
      title: 'Go to cell', value: state.address.split(':')[0], confirmLabel: 'Go',
      onSubmit: (value) => editor.current?.command('goTo', { value: value.trim() }),
    })}><Text numberOfLines={1} style={[styles.address, { color: theme.blue }]}>{state.address || 'A1'}</Text></AppPressable>
    <Tool icon="function" label="Start formula" disabled={!state.editable} onPress={() => { field.current?.focus(); change('=') }} />
    <TextInput ref={field} style={[styles.input, styles.flex, { color: theme.text, backgroundColor: theme.fill }]} accessibilityLabel="Cell value or formula"
      value={draft?.value ?? state.raw} editable={state.editable} autoCapitalize="none" autoCorrect={false}
      onChangeText={change} onSubmitEditing={() => finish(true)} onBlur={() => finish(true)} returnKeyType="done" />
    {draft ? <>
      <Tool icon="xmark" label="Cancel edit" onPress={() => finish(false)} />
      <Tool icon="checkmark" label="Apply edit" onPress={() => finish(true)} />
    </> : <Tool icon="textformat.size" label="Format cell" disabled={!state.editable} onPress={() => editor.current?.toolbar('format')} />}
  </View>
}

type ChromeProps = {
  state: KindState
  editor: EditorRef
  open(panel: Panel, target?: NamedItem): void
}

export function OfficeTop({ state, editor, open }: ChromeProps) {
  const theme = useAppTheme()
  if (state.kind === 'spreadsheet') return <FormulaBar state={state} editor={editor} />
  if (state.kind === 'markdown' || (state.kind === 'presentation' && state.presenting)) return null
  return <View style={[styles.row, styles.border, { borderColor: theme.separator }]}>
    {state.editable && <>
      <Tool label="Undo" icon="arrow.uturn.backward" disabled={state.disabled.includes('undo')} onPress={() => editor.current?.command('undo')} />
      <Tool label="Redo" icon="arrow.uturn.forward" disabled={state.disabled.includes('redo')} onPress={() => editor.current?.command('redo')} />
    </>}
    {state.kind === 'document' ? <>
      <AppPressable accessibilityRole="button" style={styles.flex} disabled={!state.editable} onPress={() => editor.current?.command('suggest')}>
        <Text numberOfLines={1} style={[styles.label, { color: state.suggesting ? theme.green : theme.secondary }]}>{!state.editable ? 'Reading' : state.suggesting ? 'Suggesting' : 'Editing'}</Text>
      </AppPressable>
      <Tool label="Find and replace" icon="magnifyingglass" onPress={() => open('find')} />
      <Tool label="Comments" icon="text.bubble" active={state.comments.some((item) => !item.resolved)} onPress={() => open('comments')} />
      {state.editable && <>
        <Tool label="Format" icon="textformat.size" onPress={() => open('format')} />
        <Tool label="Insert" icon="plus" onPress={() => open('insert')} />
      </>}
    </> : <>
      <View style={styles.flex} />
      <Tool label="Speaker notes" icon="text.bubble" onPress={() => open('notes')} />
      {state.editable && <Tool label="Insert" icon="plus" onPress={() => open('insert')} />}
      <Tool label="Present" icon="play.fill" onPress={() => editor.current?.present(state.slideId)} />
      <Tool label="Slide options" icon="ellipsis" onPress={() => open('slides')} />
    </>}
  </View>
}

export function OfficeBottom({ state, editor, open, thumbnails }: ChromeProps & { thumbnails?: Record<string, string> }) {
  const theme = useAppTheme()
  const insets = useSafeAreaInsets()
  const strip = useRef<ScrollView>(null)
  const items = state.kind === 'spreadsheet' ? state.sheets.filter((sheet) => !sheet.hidden) : state.kind === 'presentation' ? state.slides : []
  const active = state.kind === 'spreadsheet' ? state.sheetId : state.kind === 'presentation' ? state.slideId : ''
  const index = items.findIndex((item) => item.id === active)
  useEffect(() => { strip.current?.scrollTo({ x: Math.max(0, (index - 1) * 110), animated: true }) }, [index])
  if (state.kind !== 'spreadsheet' && state.kind !== 'presentation') return null
  if (state.kind === 'presentation' && state.presenting) return null
  const slides = state.kind === 'presentation'
  return <View style={{ borderTopWidth: StyleSheet.hairlineWidth, borderColor: theme.separator, paddingBottom: insets.bottom }}>
    {state.kind === 'spreadsheet' && state.editable && <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="always">
      {toolbarItems('spreadsheet').map((item) => 'command' in item && item.command !== 'format' ?
        <Tool key={item.command} icon={item.symbol} label={item.label} active={state.active.includes(item.command)} disabled={state.disabled.includes(item.command)} onPress={() => editor.current?.toolbar(item.command)} /> : null)}
    </ScrollView>}
    <View style={styles.row}>
      {state.editable && <Tool icon="plus" label={slides ? 'Add slide' : 'Add sheet'} onPress={() => slides ? open('layout') : editor.current?.command('addSheet')} />}
      <ScrollView ref={strip} horizontal showsHorizontalScrollIndicator={false} style={styles.flex} contentContainerStyle={styles.tabs}>
        {items.map((item, i) => {
          const selected = item.id === active
          const options = () => { if (slides || state.editable) open(slides ? 'slides' : 'sheet', item) }
          return <AppPressable key={item.id} accessibilityRole="tab" accessibilityLabel={item.name} accessibilityState={{ selected }} onLongPress={options}
            onPress={() => selected ? options() : editor.current?.command(slides ? 'slide' : 'sheet', { id: item.id })}
            style={[styles.tab, { backgroundColor: selected ? theme.fillStrong : theme.fill, borderColor: selected ? theme.blue : theme.separator, opacity: item.hidden ? 0.5 : 1 }, slides && styles.slide]}>
            {slides && thumbnails?.[item.id] ? <Image source={{ uri: thumbnails[item.id] }} resizeMode="contain" style={styles.thumbnail} /> :
              <Text numberOfLines={slides ? 2 : 1} style={[styles.label, { color: selected ? theme.blue : theme.text }]}>{item.name}</Text>}
            {slides ? <Text style={[styles.number, { color: theme.text, backgroundColor: theme.elevated }]}>{i + 1}</Text> :
              <View style={[styles.accent, { backgroundColor: item.color || (selected ? theme.green : theme.separator) }]} />}
          </AppPressable>
        })}
      </ScrollView>
    </View>
  </View>
}

export function OfficePanel({ panel, target, state, editor, fileId, close }: Omit<ChromeProps, 'open'> & {
  panel: Panel
  target?: NamedItem
  fileId: string
  close(): void
}) {
  const theme = useAppTheme()
  const insets = useSafeAreaInsets()
  const [value, setValue] = useState(panel === 'notes' && state.kind === 'presentation' ? state.notes : '')
  const [replacement, setReplacement] = useState('')
  const [reply, setReply] = useState('')
  const [section, setSection] = useState('Text')
  const initial = useRef(state)
  const send = (command: string, args?: CommandArgs) => editor.current?.command(command, args)
  const finish = () => { if (panel === 'find') send('clearFind'); close() }
  const button = (label: string, onPress: () => void, selected = false, destructive = false) => (
    <AppPressable key={label} accessibilityRole="button" accessibilityState={{ selected }} onPress={onPress} style={({ pressed }) => [styles.chip, { backgroundColor: selected ? theme.fillStrong : theme.fill, opacity: pressed ? 0.5 : 1 }]}>
      <Text style={[styles.label, { color: destructive ? theme.red : selected ? theme.blue : theme.text }]}>{label}</Text>
    </AppPressable>
  )
  const group = (label: string, children: React.ReactNode) => <View style={styles.group}>
    <Text style={[styles.heading, { color: theme.secondary }]}>{label}</Text>
    <View style={styles.wrap}>{children}</View>
  </View>
  const commands = (list: Record<string, string>) => Object.entries(list).map(([key, label]) => button(label, () => send(key), state.active.includes(key)))
  const choices = (command: string, options: string[], current?: string | null) => options.map((option) => button(option.replace(/^Heading(\d)/, 'Heading $1'), () => {
    send(command, { value: option })
    if (panel !== 'format') finish()
  }, option === current))
  const palette = (command: string) => colors.map((color) => <AppPressable key={color} accessibilityRole="button" accessibilityLabel={color} onPress={() => {
    send(command, { value: color, id: target?.id })
    if (panel !== 'format') finish()
  }} style={[styles.swatch, { backgroundColor: color, borderColor: theme.separator }]} />)
  const field = [styles.input, { color: theme.text, backgroundColor: theme.fill }]
  const insert = (command: string) => {
    finish()
    if (command === 'link' || command === 'comment') setTimeout(() => editor.current?.toolbar(command), 350)
    else send(command)
  }
  const photo = async (camera: boolean) => {
    finish()
    try {
      await new Promise((resolve) => setTimeout(resolve, 350))
      if (camera && !(await Picker.requestCameraPermissionsAsync()).granted) throw new Error('Allow camera access to take a photo.')
      const options: Picker.ImagePickerOptions = { mediaTypes: ['images'], quality: 0.88, preferredAssetRepresentationMode: Picker.UIImagePickerPreferredAssetRepresentationMode.Compatible }
      const result = camera ? await Picker.launchCameraAsync(options) : await Picker.launchImageLibraryAsync(options)
      const image = result.assets?.[0]
      if (image) send('image', { image: await uploadEditorImage(fileId, image) })
    } catch (error) { Alert.alert('Couldn’t insert image', filesErrorMessage(error)) }
  }
  const notes = initial.current.kind === 'presentation' ? initial.current : null
  const saveNotes = () => {
    if (notes && state.kind === 'presentation' && value !== notes.notes) {
      if (state.slideId !== notes.slideId || state.notes !== notes.notes) return Alert.alert('Notes changed on another device', 'Copy your draft before closing and reopen the latest notes.')
      send('notes', { id: notes.slideId, value })
    }
    finish()
  }
  return <Modal transparent animationType="slide" onRequestClose={finish} accessibilityViewIsModal>
    <KeyboardAvoidingView style={styles.overlay} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
      <AppPressable accessibilityRole="button" accessibilityLabel="Close" onPress={finish} style={styles.flex} />
      <View style={[styles.panel, { backgroundColor: theme.elevated, paddingBottom: Math.max(14, insets.bottom) }]}>
        <View style={[styles.row, styles.border, { borderColor: theme.separator }]}>
          <Tool icon="xmark" label="Close" onPress={finish} />
          <Text style={[styles.title, styles.flex, { color: theme.text }]}>{titles[panel]}</Text>
          {panel === 'notes' && state.editable ? button('Save', saveNotes, true) : <View style={styles.tool} />}
        </View>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.body}>
          {panel === 'format' && state.kind === 'document' && <>
            <View style={styles.wrap}>{['Text', 'Paragraph'].map((tab) => button(tab, () => setSection(tab), section === tab))}</View>
            {section === 'Text' ? <>
              {group('Style', choices('style', ['Normal', 'Title', 'Subtitle', 'Heading1', 'Heading2', 'Heading3'], state.styleId))}
              {group('Font', choices('fontFamily', ['Arial', 'Calibri', 'Georgia', 'Times New Roman', 'Courier New'], state.fontFamily))}
              {group('Size', choices('fontSize', sizes, String(state.fontSize)))}
              {group('Formatting', commands({ bold: 'Bold', italic: 'Italic', underline: 'Underline', strike: 'Strike', superscript: 'Superscript', subscript: 'Subscript', clear: 'Clear formatting' }))}
              {group('Text color', palette('color'))}
              {group('Highlight', <>{palette('highlight')}{button('None', () => send('highlight'))}</>)}
            </> : <>
              {group('Alignment', commands({ left: 'Left', center: 'Center', right: 'Right', justify: 'Justify' }))}
              {group('Line spacing', choices('spacing', ['1', '1.15', '1.5', '2']))}
              {group('Space after paragraph (pt)', choices('paragraphSpace', ['0', '6', '12', '18', '24']))}
              {group('Lists', commands({ bullet: 'Bullets', numbered: 'Numbers', checklist: 'Checklist' }))}
              {group('Indentation', commands({ outdent: 'Decrease', indent: 'Increase' }))}
            </>}
          </>}
          {panel === 'format' && state.kind === 'spreadsheet' && <>
            {group('Font', choices('fontFamily', ['Arial', 'Calibri', 'Georgia', 'Times New Roman', 'Courier New']))}
            {group('Size', choices('fontSize', sizes))}
            {group('Number format', Object.entries({ General: '', Number: '#,##0.00', Date: 'yyyy-mm-dd', Time: 'hh:mm', Scientific: '0.00E+00' }).map(([label, value]) => button(label, () => send('numberFormat', { value }))))}
            {group('Cell', commands({ wrap: 'Wrap text', merge: 'Merge / unmerge', borders: 'All borders', currency: 'Currency', percent: 'Percent', decimals: 'More decimals', fewerDecimals: 'Fewer decimals' }))}
            {group('Text color', palette('color'))}{group('Fill', palette('fill'))}
            {group('Sheet', commands({ freeze: 'Freeze / unfreeze top row', filter: 'Toggle filter', sortAsc: 'Sort A to Z', sortDesc: 'Sort Z to A' }))}
            {group('Zoom', choices('zoom', ['0.5', '0.75', '1', '1.5', '2'], String(state.zoom)))}
          </>}
          {['color', 'highlight', 'fill', 'tabColor'].includes(panel) && group('Choose a color', palette(panel))}
          {panel === 'fontSize' && group('Points', choices('fontSize', sizes))}
          {panel === 'insert' && <>
            {group('Image', <>{button('Photos', () => { void photo(false) })}{button('Camera', () => { void photo(true) })}</>)}
            {group('Content', state.kind === 'document' ? <>
              {button('Table', () => insert('table'))}{button('Link', () => insert('link'))}{button('Page break', () => insert('pageBreak'))}{button('Comment', () => insert('comment'))}
            </> : button('Text box', () => insert('textBox')))}
          </>}
          {panel === 'comments' && state.kind === 'document' && <>
            {!state.comments.length && <Text style={{ color: theme.secondary }}>Select text in the document to add the first comment.</Text>}
            {state.comments.map((item) => <View key={item.id} style={[styles.thread, { borderColor: theme.separator }]}>
              {item.quote && <AppPressable onPress={() => { send('jump', { id: item.id }); finish() }}><Text numberOfLines={2} style={{ color: theme.blue }}>“{item.quote}”</Text></AppPressable>}
              {[item, ...item.replies].map((entry, i) => <Text key={i} style={{ color: theme.text, lineHeight: 22 }}><Text style={styles.label}>{entry.author}  </Text>{entry.text}</Text>)}
              {state.editable && <View style={styles.wrap}>{button('Reply', () => setReply(item.id), reply === item.id)}
                {button(item.resolved ? 'Reopen' : 'Resolve', () => send('resolve', { id: item.id, value: String(!item.resolved) }))}</View>}
            </View>)}
            {state.editable && <>
              <TextInput style={field} multiline value={value} onChangeText={setValue} placeholder={reply ? 'Write a reply' : 'Comment on selected text'} placeholderTextColor={theme.secondary} />
              {reply && button('Cancel reply', () => setReply(''))}
              {button(reply ? 'Send reply' : 'Add comment', () => { if (value.trim()) { send(reply ? 'reply' : 'comment', { id: reply, value: value.trim() }); setValue(''); setReply('') } }, true)}
            </>}
          </>}
          {panel === 'find' && (state.kind === 'document' || state.kind === 'spreadsheet') && <>
            <TextInput autoFocus style={field} placeholderTextColor={theme.secondary} placeholder="Find" value={value} onChangeText={(text) => { setValue(text); send('find', { value: text }) }} />
            {button('Next match (' + state.matches + ')', () => send('next'))}
            {state.editable && <>
              <TextInput style={field} placeholderTextColor={theme.secondary} placeholder="Replace with" value={replacement} onChangeText={setReplacement} />
              <View style={styles.wrap}>{button('Replace', () => send('replace', { value: replacement }))}{button('Replace all', () => send('replaceAll', { value: replacement }))}</View>
            </>}
          </>}
          {panel === 'notes' && <TextInput multiline editable={state.editable} style={[field, styles.notes]} value={value} onChangeText={setValue} placeholder="Add speaker notes" placeholderTextColor={theme.secondary} />}
          {panel === 'layout' && state.kind === 'presentation' && <View style={styles.wrap}>
            {state.layouts.map((layout) => <AppPressable key={layout.id} accessibilityRole="button" style={[styles.layout, { backgroundColor: theme.fill }]} onPress={() => { send('addSlide', { id: layout.id }); finish() }}>
              <SymbolView name="rectangle.dashed" size={32} tintColor={theme.blue} /><Text style={[styles.label, { color: theme.text }]}>{layout.name}</Text>
            </AppPressable>)}
          </View>}
          {panel === 'slides' && state.kind === 'presentation' && <>
            {button('Present from here', () => { editor.current?.present(target?.id ?? state.slideId); finish() })}
            {state.editable && <>
              {button('Duplicate slide', () => { send('duplicate'); finish() })}
              {button('Delete slide', () => { send('delete'); finish() }, false, true)}
            </>}
          </>}
          {panel === 'sheet' && target && state.kind === 'spreadsheet' && state.editable && <>
            {button('Rename ' + target.name, () => {
              finish()
              setTimeout(() => promptText({ title: 'Rename sheet', confirmLabel: 'Rename', value: target.name, onSubmit: (name) => {
                if (name.trim()) send('renameSheet', { id: target.id, value: name.trim() })
              } }), 350)
            })}
            {group('Organize', Object.entries({ duplicateSheet: 'Duplicate', moveLeft: 'Move left', moveRight: 'Move right', hideSheet: 'Hide' }).map(([command, label]) => button(label, () => { send(command, { id: target.id }); finish() })))}
            {state.sheets.some((item) => item.hidden) && group('Unhide', state.sheets.filter((item) => item.hidden).map((item) => button(item.name, () => { send('showSheet', { id: item.id }); finish() })))}
            {group('Tab color', palette('tabColor'))}
            {button('Delete sheet', () => Alert.alert('Delete “' + target.name + '”?', undefined, [
              { text: 'Cancel', style: 'cancel' },
              { text: 'Delete', style: 'destructive', onPress: () => { send('deleteSheet', { id: target.id }); finish() } },
            ]), false, true)}
          </>}
        </ScrollView>
      </View>
    </KeyboardAvoidingView>
  </Modal>
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  row: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 4, minHeight: 46 },
  border: { borderBottomWidth: StyleSheet.hairlineWidth },
  address: { maxWidth: 85, paddingLeft: 10, fontVariant: ['tabular-nums'], fontWeight: '600' },
  input: { fontSize: 16, paddingVertical: 9, paddingHorizontal: 12, borderRadius: 10, minHeight: 38 },
  tool: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 12 },
  label: { fontSize: 14, fontWeight: '600', textAlign: 'center' },
  tabs: { gap: 6, paddingHorizontal: 5, paddingVertical: 5 },
  tab: { width: 104, minHeight: 42, paddingHorizontal: 5, justifyContent: 'center', borderWidth: 1, borderRadius: 10, overflow: 'hidden' },
  accent: { position: 'absolute', bottom: 0, left: 0, right: 0, height: 3 },
  slide: { height: 62, borderWidth: 2 },
  thumbnail: { ...StyleSheet.absoluteFill, width: '100%', height: '100%' },
  number: { position: 'absolute', bottom: 1, left: 1, fontSize: 10, borderRadius: 5, paddingHorizontal: 4, paddingVertical: 1 },
  panel: { maxHeight: '86%', borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingTop: 6 },
  overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.32)', justifyContent: 'flex-end' },
  title: { fontSize: 17, fontWeight: '600', textAlign: 'center' },
  heading: { fontWeight: '600', fontSize: 14 },
  body: { padding: 18, gap: 16 },
  wrap: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  group: { gap: 10 },
  chip: { paddingHorizontal: 14, borderRadius: 12, minHeight: 44, justifyContent: 'center' },
  swatch: { width: 42, height: 42, borderRadius: 22, borderWidth: 1 },
  thread: { gap: 10, borderBottomWidth: StyleSheet.hairlineWidth, paddingBottom: 12 },
  notes: { minHeight: 180, textAlignVertical: 'top' },
  layout: { width: '48%', minHeight: 90, borderRadius: 12, padding: 10, alignItems: 'center', justifyContent: 'center', gap: 8 },
})

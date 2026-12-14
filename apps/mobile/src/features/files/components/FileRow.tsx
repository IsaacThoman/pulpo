import type { FileNode } from '@pulpo/contracts'
import { memo, useRef } from 'react'
import { ActivityIndicator, Platform, StyleSheet, Text, View } from 'react-native'
import { ItemContextMenuView, itemContextMenuAvailable, type ContextMenuAction } from '../../../native/ItemContextMenuView'
import { AppPressable, SCROLL_PRESS_DELAY } from '../../../platform/AppPressable'
import { longPressDuration } from '../../../platform/longPress'
import { showActions } from '../../../platform/materialActions'
import { SymbolView } from '../../../platform/SymbolView'
import { useAppTheme } from '../../../theme'
import { fileIcon, fileSubtitle, openedKind } from '../display'
import { fileMenuSections } from '../materialFiles'
import { SelectionCheckbox } from './SelectionCheckbox'

export const FILE_ROW_HEIGHT = 64

interface Props {
  node: FileNode
  actions: ContextMenuAction[]
  /** Selection mode: tapping toggles; the menu stays available. */
  selecting?: boolean
  selected?: boolean
  busy?: boolean
  last?: boolean
  /** In place of the item's usual details (the trash shows each item's deadline). */
  subtitle?: string
  /** Whether tapping opens a folder, marked with a chevron; by default, whether the item is one. */
  opensFolder?: boolean
  onPress: (node: FileNode) => void
  onAction: (node: FileNode, action: string) => void
  /** Android has no native menu view: long pressing starts selecting, and each row has a menu button. */
  onLongPress?: (node: FileNode) => void
}

/** One item in a Files list: its icon, name, details, and marks for pinned and suggested items. */
export const FileRow = memo(function FileRow({ node, actions, selecting, selected, busy, last, subtitle = fileSubtitle(node), opensFolder, onPress, onAction, onLongPress }: Props) {
  const theme = useAppTheme()
  const icon = fileIcon(node)
  const folder = opensFolder ?? openedKind(node) === 'folder'
  const label = `${node.name}, ${subtitle}${node.suggestion ? ', suggested by the agent' : ''}${node.pinned ? ', pinned' : ''}`
  const android = Platform.OS === 'android'
  const spinning = busy || node.status === 'pending'
  const content = (
    <View style={[styles.row, { minHeight: FILE_ROW_HEIGHT }, android && selecting && selected && { backgroundColor: theme.fillStrong }]}>
      {selecting && android ? <View style={styles.androidCheck}><SelectionCheckbox checked={Boolean(selected)} /></View> : selecting ? (
        <SymbolView
          name={selected ? 'checkmark.circle.fill' : 'circle'}
          size={22}
          tintColor={selected ? theme.blue : theme.tertiary}
          style={styles.check}
        />
      ) : null}
      <View style={styles.icon}>
        <SymbolView name={icon.symbol as never} size={28} tintColor={icon.tint} />
        {node.kind === 'shortcut' ? (
          <View style={[styles.shortcutBadge, { backgroundColor: theme.elevated }]}>
            <SymbolView name="arrow.turn.up.right" size={9} tintColor={theme.text} />
          </View>
        ) : null}
      </View>
      <View style={[styles.text, android ? !spinning && styles.textAndroid : !last && { borderBottomColor: theme.separator, borderBottomWidth: StyleSheet.hairlineWidth }]}>
        <View style={styles.titleLine}>
          <Text numberOfLines={1} style={[styles.name, { color: theme.text }]}>{node.name}</Text>
          {node.pinned ? <SymbolView name="pin.fill" size={11} tintColor={theme.orange} /> : null}
          {node.suggestion ? (
            <View style={[styles.badge, { backgroundColor: theme.fillStrong }]}>
              <Text style={[styles.badgeText, { color: theme.green }]}>Suggested</Text>
            </View>
          ) : null}
        </View>
        <Text numberOfLines={1} style={[styles.subtitle, { color: theme.secondary }]}>{subtitle}</Text>
        <View style={styles.trailing}>
          {spinning ? <ActivityIndicator size="small" color={theme.secondary} /> : folder && !selecting && !android ? <SymbolView name="chevron.right" size={13} tintColor={theme.tertiary} /> : null}
        </View>
      </View>
    </View>
  )
  if (Platform.OS === 'ios' && itemContextMenuAvailable) {
    return (
      <ItemContextMenuView
        accessible
        accessibilityLabel={label}
        accessibilityRole="button"
        accessibilityState={{ selected: selecting ? selected : undefined }}
        accessibilityHint={selecting ? 'Selects it' : 'Opens it'}
        actions={actions}
        preview={{ title: node.name, subtitle, systemImage: icon.symbol, tint: icon.tint }}
        onAction={(action) => onAction(node, action)}
        onPress={() => onPress(node)}
        testID={`file-row-${node.name}`}
      >
        <View pointerEvents="none">{content}</View>
      </ItemContextMenuView>
    )
  }
  const row = (
    <AppPressable
      accessibilityLabel={label}
      accessibilityRole={android && selecting ? 'checkbox' : 'button'}
      accessibilityState={android && selecting ? { checked: Boolean(selected) } : { selected: selecting ? selected : undefined }}
      // Android ripples only once a touch is not the start of a fling.
      delayLongPress={longPressDuration(350) - (SCROLL_PRESS_DELAY ?? 0)}
      unstable_pressDelay={SCROLL_PRESS_DELAY}
      onLongPress={() => onLongPress?.(node)}
      onPress={() => onPress(node)}
      style={({ pressed }) => [android && styles.flex, pressed && !android && { opacity: 0.6 }]}
      testID={`file-row-${node.name}`}
    >
      {content}
    </AppPressable>
  )
  if (!android) return row
  return (
    <View style={styles.androidRow}>
      {row}
      {selecting ? null : <RowMenuButton node={node} actions={actions} onAction={onAction} />}
    </View>
  )
})

/**
 * Android: the row's overflow button, drawn in React Native; it opens the one shared menu at the
 * button, so a long list doesn't mount a Compose menu per row.
 */
function RowMenuButton({ node, actions, onAction }: Pick<Props, 'node' | 'actions' | 'onAction'>) {
  const theme = useAppTheme()
  const button = useRef<View>(null)
  const open = () => {
    const menu = fileMenuSections(actions, (id) => onAction(node, id)).flatMap((section) => section.actions)
    const target = button.current
    if (!target) {
      showActions(node.name, menu)
      return
    }
    target.measureInWindow((x, y, width, height) => {
      showActions(node.name, menu, width > 0 ? { x: x + width / 2, y: y + height / 2 } : undefined)
    })
  }
  return (
    <AppPressable
      accessibilityLabel={`More options for ${node.name}`}
      accessibilityRole="button"
      android_ripple={{ borderless: true }}
      onPress={open}
      ref={button}
      style={styles.androidMenu}
      unstable_pressDelay={SCROLL_PRESS_DELAY}
    >
      <SymbolView name="ellipsis" size={24} tintColor={theme.text} />
    </AppPressable>
  )
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', paddingLeft: 16 },
  check: { width: 26, height: 26, marginRight: 10 },
  icon: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center', marginRight: 14 },
  shortcutBadge: { position: 'absolute', right: -2, bottom: -2, width: 15, height: 15, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  text: { flex: 1, alignSelf: 'stretch', justifyContent: 'center', paddingRight: 44, paddingVertical: 10 },
  titleLine: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  name: { flexShrink: 1, fontSize: 17, lineHeight: 22 },
  subtitle: { fontSize: 13, lineHeight: 18, marginTop: 1 },
  badge: { borderRadius: 6, paddingHorizontal: 6, paddingVertical: 1 },
  badgeText: { fontSize: 11, fontWeight: '600' },
  trailing: { position: 'absolute', right: 16, top: 0, bottom: 0, justifyContent: 'center' },
  flex: { flex: 1 },
  textAndroid: { paddingRight: 8 },
  androidRow: { flexDirection: 'row', alignItems: 'center' },
  // The checkbox's touch area is wider than its box, which lines up with the row's content edge.
  androidCheck: { marginLeft: -12 },
  androidMenu: { width: 48, height: 48, marginRight: 4, alignItems: 'center', justifyContent: 'center' },
})

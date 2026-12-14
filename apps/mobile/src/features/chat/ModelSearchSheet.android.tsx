import { useMemo, useState } from 'react'
import { SectionList, StyleSheet, Text } from 'react-native'
import { Host, Icon, IconToggleButton, ListItem, Text as ComposeText, useMaterialColors } from '@expo/ui/jetpack-compose'
import { selectable } from '@expo/ui/jetpack-compose/modifiers'
import { MaterialDialog, MaterialField } from '../../platform/MaterialUI'
import { materialIcon } from '../../platform/materialIcons'
import { useAppTheme } from '../../theme'
import { searchModelSections } from './modelMenu'
import type { ModelSearchSheetProps, SearchableModel } from './ModelSearchSheet'

function ModelRow<T extends SearchableModel>({ model, selected, favorite, onSelect, onToggleFavorite }: { model: T; selected: boolean; favorite: boolean; onSelect: (model: T) => void; onToggleFavorite: (model: T) => void }) {
  const colors = useMaterialColors()
  return <Host matchContents={{ vertical: true }} style={styles.row} ignoreSafeAreaKeyboardInsets>
    <ListItem modifiers={[selectable(selected, () => onSelect(model), 'radioButton')]} colors={{ containerColor: selected ? colors.secondaryContainer : colors.surface }}>
      <ListItem.HeadlineContent><ComposeText style={{ typography: 'bodyLarge' }}>{model.name}</ComposeText></ListItem.HeadlineContent>
      <ListItem.LeadingContent><Icon source={model.menuIcon ?? model.icon} tint={null} size={24} /></ListItem.LeadingContent>
      <ListItem.TrailingContent>
        <IconToggleButton checked={favorite} onCheckedChange={() => onToggleFavorite(model)}>
          <Icon source={materialIcon(favorite ? 'star.fill' : 'star')} size={24} contentDescription={favorite ? `Remove ${model.name} from favorites` : `Add ${model.name} to favorites`} />
        </IconToggleButton>
      </ListItem.TrailingContent>
    </ListItem>
  </Host>
}

export function ModelSearchSheet<T extends SearchableModel>({ models, selectedId, favoriteIds, providerOrder, onSelect, onToggleFavorite, onClose }: ModelSearchSheetProps<T>) {
  const theme = useAppTheme()
  const [query, setQuery] = useState('')
  const sections = useMemo(() => searchModelSections(models, providerOrder, query).map((section) => ({ ...section, data: section.models })), [models, providerOrder, query])
  const favorites = useMemo(() => new Set(favoriteIds), [favoriteIds])
  return <MaterialDialog visible fullScreen="compact" title="Models" onClose={onClose}>
    <MaterialField label="Search models" icon="magnifyingglass" value={query} onChangeText={setQuery} autoFocus autoCapitalize="none" autoCorrect={false} returnKeyType="search"
      trailingAction={query ? { label: 'Clear search', icon: 'xmark', onPress: () => setQuery('') } : undefined} />
    <SectionList
      sections={sections}
      keyExtractor={(model) => model.id}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      stickySectionHeadersEnabled={false}
      initialNumToRender={16}
      style={styles.list}
      renderSectionHeader={({ section }) => <Text accessibilityRole="header" style={[styles.header, { color: theme.secondary }]}>{section.label}</Text>}
      renderItem={({ item }) => <ModelRow model={item} selected={item.id === selectedId} favorite={favorites.has(item.id)} onSelect={onSelect} onToggleFavorite={onToggleFavorite} />}
      ListEmptyComponent={<Text style={[styles.empty, { color: theme.secondary }]}>{query.trim() ? `No models match “${query.trim()}”` : 'No models available'}</Text>}
    />
  </MaterialDialog>
}

const styles = StyleSheet.create({
  row: { width: '100%' },
  list: { flex: 1, marginTop: 8 },
  header: { fontSize: 14, fontWeight: '500', paddingHorizontal: 16, paddingTop: 16, paddingBottom: 8 },
  empty: { fontSize: 14, padding: 16 },
})

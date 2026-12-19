import { memo, useCallback, useMemo, useState } from 'react'
import { Image, SectionList, StyleSheet, Text, View } from 'react-native'
import { useMaterialColors } from '@expo/ui/jetpack-compose'
import { AppPressable, SCROLL_PRESS_DELAY } from '../../platform/AppPressable'
import { MaterialDialog, MaterialField } from '../../platform/MaterialUI'
import { SymbolView } from '../../platform/SymbolView'
import { useAppTheme } from '../../theme'
import { searchModelSections } from './modelMenu'
import type { ModelSearchSheetProps, SearchableModel } from './ModelSearchSheet'

type ModelRowProps<T extends SearchableModel> = { model: T; selected: boolean; favorite: boolean; onSelect: (model: T) => void; onToggleFavorite: (model: T) => void }

/**
 * A Material list item drawn in React Native: the catalog mounts many rows, and a Compose host per
 * row made scrolling and typing a search stutter. Unchanged rows skip re-rendering as the query changes.
 */
const ModelRow = memo(function ModelRow<T extends SearchableModel>({ model, selected, favorite, onSelect, onToggleFavorite }: ModelRowProps<T>) {
  const colors = useMaterialColors()
  return <View style={[styles.row, { backgroundColor: selected ? colors.secondaryContainer : colors.surface }]}>
    <AppPressable
      accessibilityLabel={model.name}
      accessibilityRole="radio"
      accessibilityState={{ checked: selected }}
      onPress={() => onSelect(model)}
      style={styles.rowMain}
      unstable_pressDelay={SCROLL_PRESS_DELAY}
    >
      <Image accessibilityIgnoresInvertColors source={model.menuIcon ?? model.icon} style={styles.icon} />
      <Text numberOfLines={2} style={[styles.name, { color: colors.onSurface }]}>{model.name}</Text>
    </AppPressable>
    <AppPressable
      accessibilityLabel={favorite ? `Remove ${model.name} from favorites` : `Add ${model.name} to favorites`}
      accessibilityRole="button"
      android_ripple={{ borderless: true }}
      onPress={() => onToggleFavorite(model)}
      style={styles.favorite}
    >
      <SymbolView name={favorite ? 'star.fill' : 'star'} size={24} tintColor={favorite ? colors.primary : colors.onSurfaceVariant} />
    </AppPressable>
  </View>
}) as <T extends SearchableModel>(props: ModelRowProps<T>) => React.JSX.Element

const modelKeyExtractor = (model: SearchableModel) => model.id

export function ModelSearchSheet<T extends SearchableModel>({ models, selectedId, favoriteIds, providerOrder, onSelect, onToggleFavorite, onClose }: ModelSearchSheetProps<T>) {
  const theme = useAppTheme()
  const [query, setQuery] = useState('')
  const sections = useMemo(() => searchModelSections(models, providerOrder, query).map((section) => ({ ...section, data: section.models })), [models, providerOrder, query])
  const favorites = useMemo(() => new Set(favoriteIds), [favoriteIds])
  const renderSectionHeader = useCallback(
    ({ section }: { section: { label: string } }) => <Text accessibilityRole="header" style={[styles.header, { color: theme.secondary }]}>{section.label}</Text>,
    [theme.secondary],
  )
  const renderItem = useCallback(
    ({ item }: { item: T }) => <ModelRow model={item} selected={item.id === selectedId} favorite={favorites.has(item.id)} onSelect={onSelect} onToggleFavorite={onToggleFavorite} />,
    [favorites, onSelect, onToggleFavorite, selectedId],
  )
  return <MaterialDialog visible fullScreen="compact" title="Models" onClose={onClose}>
    <MaterialField label="Search models" icon="magnifyingglass" value={query} onChangeText={setQuery} autoFocus autoCapitalize="none" autoCorrect={false} returnKeyType="search"
      trailingAction={query ? { label: 'Clear search', icon: 'xmark', onPress: () => setQuery('') } : undefined} />
    <SectionList
      sections={sections}
      keyExtractor={modelKeyExtractor}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      stickySectionHeadersEnabled={false}
      initialNumToRender={16}
      style={styles.list}
      renderSectionHeader={renderSectionHeader}
      renderItem={renderItem}
      ListEmptyComponent={<Text style={[styles.empty, { color: theme.secondary }]}>{query.trim() ? `No models match “${query.trim()}”` : 'No models available'}</Text>}
    />
  </MaterialDialog>
}

const styles = StyleSheet.create({
  row: { width: '100%', minHeight: 56, flexDirection: 'row', alignItems: 'center' },
  rowMain: { flex: 1, minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 16, paddingLeft: 16, paddingVertical: 8 },
  icon: { width: 24, height: 24 },
  name: { flex: 1, fontSize: 16, lineHeight: 24, letterSpacing: 0.5 },
  favorite: { width: 48, height: 48, marginRight: 8, alignItems: 'center', justifyContent: 'center' },
  list: { flex: 1, marginTop: 8 },
  header: { fontSize: 14, fontWeight: '500', paddingHorizontal: 16, paddingTop: 16, paddingBottom: 8 },
  empty: { fontSize: 14, padding: 16 },
})

import type { ImageSourcePropType } from 'react-native'

export type SearchableModel = { id: string; name: string; lab: string; providerGroupId: string; icon: ImageSourcePropType; menuIcon?: ImageSourcePropType }
export type ModelSearchSheetProps<T extends SearchableModel> = {
  models: T[]
  selectedId: string
  favoriteIds: string[]
  providerOrder: string[]
  onSelect: (model: T) => void
  onToggleFavorite: (model: T) => void
  onClose: () => void
}

/** The full model catalog with search and favorites; Android only, since iOS browses models by lab in its native menu. */
export function ModelSearchSheet<T extends SearchableModel>(_props: ModelSearchSheetProps<T>) { return null }

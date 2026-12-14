import { orderedModelsById, resolveVisibleOrder } from './modelPreferences'

export const FAVORITES_SECTION = '__favorites__'
type MenuModel = { id: string; providerGroupId: string; lab: string }

/** Shared section membership and ordering for both native menu presentations. */
export function resolveModelMenu<T extends MenuModel>(models: T[], favoriteIds: string[], providerOrder: string[], requestedSection: string) {
  const providerIds = [...new Set(models.map((model) => model.providerGroupId))]
  const sections = [
    { id: FAVORITES_SECTION, label: 'Favorites' },
    ...resolveVisibleOrder(providerOrder, providerIds).map((id) => ({ id, label: models.find((model) => model.providerGroupId === id)!.lab })),
  ]
  const section = sections.some((candidate) => candidate.id === requestedSection) ? requestedSection : FAVORITES_SECTION
  const visibleModels = section === FAVORITES_SECTION
    ? orderedModelsById(models, [...new Set(favoriteIds)])
    : models.filter((model) => model.providerGroupId === section)
  return { sections, section, sectionLabel: sections.find((candidate) => candidate.id === section)!.label, visibleModels }
}

/**
 * Every model matching a search, grouped by lab in the menu's lab order. Each word of the query
 * must appear in the model's or its lab's name; an empty query lists the whole catalog.
 */
export function searchModelSections<T extends MenuModel & { name: string }>(models: T[], providerOrder: string[], query: string) {
  const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
  const matches = (model: T) => {
    const text = `${model.name} ${model.lab}`.toLocaleLowerCase()
    return terms.every((term) => text.includes(term))
  }
  const providerIds = [...new Set(models.map((model) => model.providerGroupId))]
  return resolveVisibleOrder(providerOrder, providerIds)
    .map((id) => ({ id, label: models.find((model) => model.providerGroupId === id)!.lab, models: models.filter((model) => model.providerGroupId === id && matches(model)) }))
    .filter((section) => section.models.length > 0)
}

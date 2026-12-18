/**
 * Every mutation Univer's open-source sheet plugins register, and what the bridge does with it.
 * A mutation missing from both lists is a sync gap: the bridge counts it (`unsynced`) and a test
 * fails when Univer (or a new plugin) registers one, so upgrades can't silently drop edits.
 */

/** How a local mutation marks state for the next flush into the model. */
export type MutationKind =
  | 'cells' // sheet.mutation.set-range-values: the cells in `cellValue`
  | 'numfmt' // number formats, written into cell styles by ranges
  | 'cell' // one cell by row/col params (rich links)
  | 'insert-rows' | 'remove-rows' | 'insert-cols' | 'remove-cols' // grid structure
  | 'move-rows' | 'move-cols' | 'move-range' | 'reorder-range' // content moved inside the grid
  | 'rows' | 'cols' // row/column sizes, visibility, styles
  | 'row-count' | 'col-count'
  | 'merges'
  | 'meta' // sheet name, tab color, visibility, frozen panes, gridlines
  | 'sheets' // sheet added, removed, reordered
  | 'calculation'
  | 'names' // defined names
  | 'plugin' // a plugin's state (conditional formats, validation, filter, notes, comments, drawings)

export const SYNCED_MUTATIONS: Readonly<Record<string, MutationKind>> = {
  'sheet.mutation.set-range-values': 'cells',
  'sheet.mutation.set.numfmt': 'numfmt',
  'sheet.mutation.remove.numfmt': 'numfmt',
  'sheets.mutation.update-rich-hyper-link': 'cell',
  'sheet.mutation.insert-row': 'insert-rows',
  'sheet.mutation.remove-rows': 'remove-rows',
  'sheet.mutation.insert-col': 'insert-cols',
  'sheet.mutation.remove-col': 'remove-cols',
  'sheet.mutation.move-rows': 'move-rows',
  'sheet.mutation.move-columns': 'move-cols',
  'sheet.mutation.move-range': 'move-range',
  'sheet.mutation.reorder-range': 'reorder-range',
  'sheet.mutation.set-worksheet-row-height': 'rows',
  'sheet.mutation.set-worksheet-row-is-auto-height': 'rows',
  'sheet.mutation.set-row-hidden': 'rows',
  'sheet.mutation.set-row-visible': 'rows',
  'sheet.mutation.set-row-data': 'rows',
  'sheet.mutation.set-worksheet-col-width': 'cols',
  'sheet.mutation.set-col-hidden': 'cols',
  'sheet.mutation.set-col-visible': 'cols',
  'sheet.mutation.set-col-data': 'cols',
  'sheet.mutation.set-worksheet-row-count': 'row-count',
  'sheet.mutation.set-worksheet-column-count': 'col-count',
  'sheet.mutation.add-worksheet-merge': 'merges',
  'sheet.mutation.remove-worksheet-merge': 'merges',
  'sheet.mutation.set-frozen': 'meta',
  'sheet.mutation.set-worksheet-name': 'meta',
  'sheet.mutation.set-tab-color': 'meta',
  'sheet.mutation.set-worksheet-hidden': 'meta',
  'sheet.mutation.toggle-gridlines': 'meta',
  'sheet.mutation.insert-sheet': 'sheets',
  'sheet.mutation.remove-sheet': 'sheets',
  'sheet.mutation.set-worksheet-order': 'sheets',
  'sheet.mutation.set-workbook-calculation-settings': 'calculation',
  'formula.mutation.set-defined-name': 'names',
  'formula.mutation.remove-defined-name': 'names',
  'sheet.mutation.add-conditional-rule': 'plugin',
  'sheet.mutation.delete-conditional-rule': 'plugin',
  'sheet.mutation.set-conditional-rule': 'plugin',
  'sheet.mutation.move-conditional-rule': 'plugin',
  'data-validation.mutation.addRule': 'plugin',
  'data-validation.mutation.removeRule': 'plugin',
  'data-validation.mutation.updateRule': 'plugin',
  'sheet.mutation.set-filter-range': 'plugin',
  'sheet.mutation.set-filter-criteria': 'plugin',
  'sheet.mutation.remove-filter': 'plugin',
  'sheet.mutation.update-note': 'plugin',
  'sheet.mutation.remove-note': 'plugin',
  'sheet.mutation.update-note-position': 'plugin',
  'sheet.mutation.toggle-note-popup': 'plugin',
  'thread-comment.mutation.add-comment': 'plugin',
  'thread-comment.mutation.update-comment': 'plugin',
  'thread-comment.mutation.delete-comment': 'plugin',
  'thread-comment.mutation.resolve-comment': 'plugin',
  'thread-comment.mutation.update-comment-ref': 'plugin',
  'sheet.mutation.set-drawing-apply': 'plugin',
}

/**
 * Mutations deliberately not synced, with the reason. Computed state is recomputed by every
 * replica; features whose UI Pulpo doesn't offer can't emit them from a user's action.
 */
export const IGNORED_MUTATIONS: Readonly<Record<string, string>> = {
  // The formula engine's own bookkeeping and results: each replica computes values itself.
  'formula.mutation.register-function': 'engine',
  'formula.mutation.remove-feature-calculation': 'engine',
  'formula.mutation.remove-other-formula': 'engine',
  'formula.mutation.remove-super-table': 'engine',
  'formula.mutation.set-array-formula-data': 'computed',
  'formula.mutation.set-cell-formula-dependency-calculation': 'engine',
  'formula.mutation.set-cell-formula-dependency-calculation-result': 'engine',
  'formula.mutation.set-feature-calculation': 'engine',
  'formula.mutation.set-formula-calculation-notification': 'engine',
  'formula.mutation.set-formula-calculation-result': 'computed',
  'formula.mutation.set-formula-calculation-start': 'engine',
  'formula.mutation.set-formula-calculation-stop': 'engine',
  'formula.mutation.set-formula-data': 'mirror of cell formulas (synced as cells)',
  'formula.mutation.set-formula-dependency-calculation': 'engine',
  'formula.mutation.set-formula-dependency-calculation-result': 'engine',
  'formula.mutation.set-formula-string-batch-calculation': 'engine',
  'formula.mutation.set-formula-string-batch-calculation-result': 'engine',
  'formula.mutation.set-image-formula-data': 'computed',
  'formula.mutation.set-other-formula': 'engine (rule formulas are synced with their rules)',
  'formula.mutation.set-query-formula-dependency': 'engine',
  'formula.mutation.set-query-formula-dependency-all': 'engine',
  'formula.mutation.set-query-formula-dependency-all-result': 'engine',
  'formula.mutation.set-query-formula-dependency-result': 'engine',
  'formula.mutation.set-super-table': 'engine',
  'formula.mutation.set-super-table-option': 'engine',
  'formula.mutation.set-trigger-formula-calculation-start': 'engine',
  // Derived or view state.
  'sheet.mutation.set-worksheet-row-auto-height': 'auto heights are measured on every replica',
  'sheet.mutation.data-validation-formula-mark-dirty': 'engine',
  'sheet.mutation.mark-dirty-filter-change': 'filter results are computed',
  'sheet.mutation.re-calc-filter': 'filter results are computed',
  'sheet.mutation.empty': 'no-op',
  'sheet.mutation.copy-worksheet-end': 'marker after a copied sheet (the sheet is synced)',
  'sheet.operation.clear-drawing-transformer': 'selection handles',
  // The cell editor's own document (its text reaches the sheet as set-range-values).
  'doc.mutation.rich-text-editing': 'cell editor',
  'doc.mutation.rename-doc': 'cell editor',
  'doc.mutation.set-permission-rule': 'documents only',
  'doc.mutation.set-permission-rules': 'documents only',
  // Not offered in Pulpo's UI (and not in the model): protection, table styles, legacy link model.
  'sheet.mutation.add-range-protection': 'protection UI hidden',
  'sheet.mutation.delete-range-protection': 'protection UI hidden',
  'sheet.mutation.set-range-protection': 'protection UI hidden',
  'sheet.mutation.add-worksheet-protection': 'protection UI hidden',
  'sheet.mutation.delete-worksheet-protection': 'protection UI hidden',
  'sheet.mutation.set-worksheet-protection': 'protection UI hidden',
  'sheet.mutation.set-worksheet-permission-points': 'protection UI hidden',
  'sheet.mutation.add-range-theme': 'tables are not offered',
  'sheet.mutation.remove-range-theme': 'tables are not offered',
  'sheet.mutation.set-range-theme': 'tables are not offered',
  'sheet.mutation.register-worksheet-range-theme-style': 'tables are not offered',
  'sheet.mutation.remove-worksheet-range-theme-style': 'tables are not offered',
  'sheet.mutation.set-worksheet-range-theme-style': 'tables are not offered',
  'sheet.mutation.unregister-worksheet-range-theme-style': 'tables are not offered',
  'sheets.mutation.add-hyper-link': 'legacy link model (links live in cell rich text)',
  'sheets.mutation.remove-hyper-link': 'legacy link model (links live in cell rich text)',
  'sheets.mutation.update-hyper-link': 'legacy link model (links live in cell rich text)',
  'sheets.mutation.update-hyper-link-ref': 'legacy link model (links live in cell rich text)',
  'sheet.mutation.set-worksheet-background-image': 'not offered',
  'sheet.mutation.set-gridlines-color': 'not offered (footer menus hidden)',
  'sheet.mutation.set-worksheet-default-style': 'API only; the default font is the workbook setting',
  'sheet.mutation.set-workbook-name': 'the workbook name is the file name',
}

/** Registered mutation ids that are neither synced nor deliberately ignored. */
export function unclassifiedMutations(ids: Iterable<string>): string[] {
  return [...ids].filter((id) => !(id in SYNCED_MUTATIONS) && !(id in IGNORED_MUTATIONS)).sort()
}

/**
 * Creates the Univer instance behind the spreadsheet editor: the open-source presets only (never
 * `@univerjs-pro` or presets that pull it in), Pulpo's locale, and no Univer ribbon or header
 * menu (Pulpo's own menu bar and toolbar drive Univer's commands). The formula bar, sheet tabs,
 * context menus, and function autocompletion stay Univer's, restyled by `univer-theme.css`.
 */
import { createUniver, LocaleType, mergeLocales, type FUniver, type Univer } from '@univerjs/presets'
import { UniverSheetsCorePreset } from '@univerjs/preset-sheets-core'
import sheetsCoreEnUS from '@univerjs/preset-sheets-core/locales/en-US'
import sheetsCoreEsES from '@univerjs/preset-sheets-core/locales/es-ES'
import { UniverSheetsConditionalFormattingPreset } from '@univerjs/preset-sheets-conditional-formatting'
import cfEnUS from '@univerjs/preset-sheets-conditional-formatting/locales/en-US'
import cfEsES from '@univerjs/preset-sheets-conditional-formatting/locales/es-ES'
import { UniverSheetsDataValidationPreset } from '@univerjs/preset-sheets-data-validation'
import dvEnUS from '@univerjs/preset-sheets-data-validation/locales/en-US'
import dvEsES from '@univerjs/preset-sheets-data-validation/locales/es-ES'
import { UniverSheetsFilterPreset } from '@univerjs/preset-sheets-filter'
import filterEnUS from '@univerjs/preset-sheets-filter/locales/en-US'
import filterEsES from '@univerjs/preset-sheets-filter/locales/es-ES'
import { UniverSheetsSortPreset } from '@univerjs/preset-sheets-sort'
import sortEnUS from '@univerjs/preset-sheets-sort/locales/en-US'
import sortEsES from '@univerjs/preset-sheets-sort/locales/es-ES'
import { UniverSheetsFindReplacePreset } from '@univerjs/preset-sheets-find-replace'
import findEnUS from '@univerjs/preset-sheets-find-replace/locales/en-US'
import findEsES from '@univerjs/preset-sheets-find-replace/locales/es-ES'
import { UniverSheetsNotePreset } from '@univerjs/preset-sheets-note'
import noteEnUS from '@univerjs/preset-sheets-note/locales/en-US'
import noteEsES from '@univerjs/preset-sheets-note/locales/es-ES'
import { UniverSheetsThreadCommentPreset } from '@univerjs/preset-sheets-thread-comment'
import commentEnUS from '@univerjs/preset-sheets-thread-comment/locales/en-US'
import commentEsES from '@univerjs/preset-sheets-thread-comment/locales/es-ES'
import { UniverSheetsHyperLinkPreset } from '@univerjs/preset-sheets-hyper-link'
import linkEnUS from '@univerjs/preset-sheets-hyper-link/locales/en-US'
import linkEsES from '@univerjs/preset-sheets-hyper-link/locales/es-ES'
import { UniverSheetsDrawingPreset } from '@univerjs/preset-sheets-drawing'
import drawingEnUS from '@univerjs/preset-sheets-drawing/locales/en-US'
import drawingEsES from '@univerjs/preset-sheets-drawing/locales/es-ES'

import '@univerjs/preset-sheets-core/lib/index.css'
import '@univerjs/preset-sheets-conditional-formatting/lib/index.css'
import '@univerjs/preset-sheets-data-validation/lib/index.css'
import '@univerjs/preset-sheets-filter/lib/index.css'
import '@univerjs/preset-sheets-sort/lib/index.css'
import '@univerjs/preset-sheets-find-replace/lib/index.css'
import '@univerjs/preset-sheets-note/lib/index.css'
import '@univerjs/preset-sheets-thread-comment/lib/index.css'
import '@univerjs/preset-sheets-hyper-link/lib/index.css'
import '@univerjs/preset-sheets-drawing/lib/index.css'
import './univer-theme.css'

export type SheetLocale = 'en-US' | 'es-ES'

export interface CreatedUniver {
  univer: Univer
  api: FUniver
}

/** Fonts offered by Univer's own pickers (Pulpo's toolbar has its own list). */
const FONTS = ['Arial', 'Calibri', 'Cambria', 'Courier New', 'Georgia', 'Helvetica', 'Inter', 'Roboto', 'Times New Roman', 'Trebuchet MS', 'Verdana']

export function createSheetsUniver(container: HTMLElement, options: { locale: SheetLocale; dark: boolean }): CreatedUniver {
  const spanish = options.locale === 'es-ES'
  const { univer, univerAPI } = createUniver({
    locale: spanish ? LocaleType.ES_ES : LocaleType.EN_US,
    locales: {
      [LocaleType.EN_US]: mergeLocales(sheetsCoreEnUS, cfEnUS, dvEnUS, filterEnUS, sortEnUS, findEnUS, noteEnUS, commentEnUS, linkEnUS, drawingEnUS),
      [LocaleType.ES_ES]: mergeLocales(sheetsCoreEsES, cfEsES, dvEsES, filterEsES, sortEsES, findEsES, noteEsES, commentEsES, linkEsES, drawingEsES),
    },
    darkMode: options.dark,
    presets: [
      UniverSheetsCorePreset({
        container,
        // Pulpo's header, menu bar and toolbar replace Univer's.
        header: true,
        toolbar: false,
        // Sheet/range permissions belong to Univer's collaboration service.
        menu: Object.fromEntries([
          'sheet.contextMenu.permission',
          'sheet.command.add-range-protection-from-sheet-bar',
          'sheet.command.delete-worksheet-protection-from-sheet-bar',
          'sheet.command.change-sheet-protection-from-sheet-bar',
          'sheet.command.view-sheet-permission-from-sheet-bar',
        ].map((id) => [id, { hidden: true }])),
        formulaBar: true,
        footer: { sheetBar: true, statisticBar: true, menus: false, zoomSlider: false },
        customFontFamily: { override: true, list: FONTS.map((font) => ({ value: font, label: font })) },
      }),
      UniverSheetsConditionalFormattingPreset(),
      UniverSheetsDataValidationPreset(),
      UniverSheetsFilterPreset(),
      UniverSheetsSortPreset(),
      UniverSheetsFindReplacePreset(),
      UniverSheetsNotePreset(),
      UniverSheetsThreadCommentPreset(),
      UniverSheetsHyperLinkPreset(),
      UniverSheetsDrawingPreset(),
    ],
  })
  return { univer, api: univerAPI }
}

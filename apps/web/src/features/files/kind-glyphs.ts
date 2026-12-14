import type { DocKind } from '@pulpo/contracts'
import { FileText, FileSpreadsheet, Presentation, type LucideIcon } from 'lucide-react'

export interface KindGlyph {
  icon: LucideIcon
  /** Stroke colour. */
  text: string
  /** Fill for live documents; uploads of the same family are drawn outlined. */
  fill: string
}

/**
 * Each document family's glyph and colour, shared by file icons, New menus, and editor headers:
 * documents blue, spreadsheets green, presentations orange, as Office and the chat attachment
 * cards colour them. Markdown keeps its neutral look.
 */
export const DOC_KIND_GLYPHS: Readonly<Record<DocKind, KindGlyph>> = {
  markdown: { icon: FileText, text: 'text-muted-foreground', fill: '' },
  document: { icon: FileText, text: 'text-blue-600 dark:text-blue-400', fill: 'fill-blue-500/20' },
  spreadsheet: { icon: FileSpreadsheet, text: 'text-emerald-600 dark:text-emerald-400', fill: 'fill-emerald-500/20' },
  presentation: { icon: Presentation, text: 'text-orange-500 dark:text-orange-400', fill: 'fill-orange-500/20' },
}

export const PDF_GLYPH: KindGlyph = { icon: FileText, text: 'text-red-500', fill: '' }

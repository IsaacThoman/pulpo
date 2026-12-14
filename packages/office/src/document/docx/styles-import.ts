/**
 * `word/styles.xml`: document defaults, named styles (with `basedOn` chains kept as they are,
 * resolution happens in the model), the default paragraph and table styles, and table styles'
 * conditional formatting (header row, banding…), which the importer flattens onto cells.
 */
import { BUILTIN_STYLES, DEFAULT_PARAGRAPH_STYLE_ID, type DocumentDefaults, type DocumentStyle, type StyleType, type TableStyleProps } from '../styles.js'
import { mergeProps, type BorderSet, type ParagraphProps, type RunProps } from '../format.js'
import { readBorders, readParagraphProps, readRunProps, shadingColor, type ImportedRunProps } from './properties.js'
import type { DocxTheme } from './theme.js'
import { attr, child, intAttr, kids, path, twipsAttr, val, type El } from './xml.js'

/** Cell formatting a table style (or one of its conditional parts) applies. */
export interface CellFormat {
  paragraph: ParagraphProps
  run: ImportedRunProps
  shading: string | null
  borders: BorderSet | null
  verticalAlign: 'top' | 'middle' | 'bottom' | null
}

export const TABLE_CONDITIONS = ['wholeTable', 'band1Vert', 'band2Vert', 'band1Horz', 'band2Horz', 'firstCol', 'lastCol', 'firstRow', 'lastRow', 'neCell', 'nwCell', 'seCell', 'swCell'] as const
export type TableCondition = typeof TABLE_CONDITIONS[number]

export interface DocxStyle {
  /** The id in the imported document (after mapping localized built-ins to Pulpo's ids). */
  id: string
  sourceId: string
  type: StyleType | 'numbering'
  name: string
  basedOn: string | null
  next: string | null
  primary: boolean
  order: number | null
  paragraph: ParagraphProps
  run: ImportedRunProps
  characterStyle: string | null
  /** `w:numPr` in a paragraph or numbering style. */
  numId: string | null
  level: number | null
  /** Table styles: table-level borders, default cell margins, and conditional formats. */
  tableBorders: BorderSet | null
  cellPadding: TableStyleProps['cellPadding']
  conditions: Partial<Record<TableCondition, CellFormat>>
  /** Row banding size (`w:tblStyleRowBandSize`, default 1). */
  rowBand: number
  colBand: number
}

export interface DocxStyles {
  defaults: DocumentDefaults
  /** By the imported document's (mapped) id. */
  styles: Map<string, DocxStyle>
  /** Source id → imported id. */
  ids: Map<string, string>
  /** The default table style (Word's "Normal Table": cell margins of tables without a style). */
  defaultTableStyle: string | null
  /** The default character style (Word's "Default Paragraph Font"). */
  defaultCharacterStyle: string | null
}

/** Word's English names of built-in styles (`w:name`), by Pulpo's style id. */
export const WORD_BUILTIN_NAMES: Readonly<Record<string, string>> = Object.freeze({
  Normal: 'Normal', Title: 'Title', Subtitle: 'Subtitle', Quote: 'Quote', IntenseQuote: 'Intense Quote',
  Heading1: 'heading 1', Heading2: 'heading 2', Heading3: 'heading 3', Heading4: 'heading 4', Heading5: 'heading 5',
  Heading6: 'heading 6', Heading7: 'heading 7', Heading8: 'heading 8', Heading9: 'heading 9',
  ListParagraph: 'List Paragraph', Caption: 'caption', Header: 'header', Footer: 'footer',
  FootnoteText: 'footnote text', EndnoteText: 'endnote text', FootnoteReference: 'footnote reference',
  EndnoteReference: 'endnote reference', Hyperlink: 'Hyperlink', TableGrid: 'Table Grid', NoSpacing: 'No Spacing',
  TOCHeading: 'TOC Heading', TOC1: 'toc 1', TOC2: 'toc 2', TOC3: 'toc 3', CommentText: 'annotation text',
  CommentReference: 'annotation reference', ListBullet: 'List Bullet', ListNumber: 'List Number',
})

const BUILTIN_BY_NAME: ReadonlyMap<string, string> = new Map(Object.entries(WORD_BUILTIN_NAMES).map(([id, name]) => [name.toLowerCase(), id]))

function cellFormat(element: El | null, theme: DocxTheme): CellFormat {
  const tcPr = child(element, 'w:tcPr')
  const vAlign = val(child(tcPr, 'w:vAlign'))
  return {
    paragraph: readParagraphProps(child(element, 'w:pPr'), theme).props,
    run: readRunProps(child(element, 'w:rPr'), theme).props,
    shading: shadingColor(child(tcPr, 'w:shd'), theme),
    borders: readBorders(child(tcPr, 'w:tcBorders'), theme),
    verticalAlign: vAlign === 'center' ? 'middle' : vAlign === 'bottom' ? 'bottom' : vAlign === 'top' ? 'top' : null,
  }
}

/** Cell margins (`w:tblCellMar`, `w:tcMar`) in points. */
export function readCellMargins(element: El | null): TableStyleProps['cellPadding'] {
  if (!element) return null
  const padding: Record<string, number> = {}
  for (const [side, names] of [['top', ['w:top']], ['right', ['w:right', 'w:end']], ['bottom', ['w:bottom']], ['left', ['w:left', 'w:start']]] as const) {
    for (const name of names) {
      const margin = child(element, name)
      const type = attr(margin, 'type')
      const width = type && type !== 'dxa' ? null : twipsAttr(margin, 'w')
      if (width !== null && width >= 0) {
        padding[side] = width
        break
      }
    }
  }
  return Object.keys(padding).length ? padding : null
}

const STYLE_TYPES = new Set(['paragraph', 'character', 'table', 'numbering'])

export function readStyles(root: El | null, theme: DocxTheme): DocxStyles {
  const defaults: DocumentDefaults = {
    // OOXML's own defaults when docDefaults say nothing: 10 pt Times New Roman, single spacing.
    run: { fontFamily: 'Times New Roman', fontSize: 10, color: '#000000' },
    paragraph: { lineSpacing: 1, lineSpacingRule: 'auto', spaceBefore: 0, spaceAfter: 0 },
  }
  const result: DocxStyles = { defaults, styles: new Map(), ids: new Map(), defaultTableStyle: null, defaultCharacterStyle: null }
  if (!root) return result
  const docDefaults = child(root, 'w:docDefaults')
  const run = readRunProps(path(docDefaults, 'w:rPrDefault', 'w:rPr'), theme).props
  const paragraph = readParagraphProps(path(docDefaults, 'w:pPrDefault', 'w:pPr'), theme).props
  delete run.hidden
  defaults.run = mergeProps(defaults.run, run as RunProps)
  defaults.paragraph = mergeProps(defaults.paragraph, paragraph)

  const elements = kids(root, 'w:style').slice(0, 5_000)
  const taken = new Set(elements.map((element) => attr(element, 'styleId')).filter((id): id is string => !!id))
  // Localized built-ins (`Überschrift1` named "heading 1") and a default paragraph style with
  // another id take Pulpo's ids, so the editor's style menu and headings work on them.
  for (const element of elements) {
    const sourceId = attr(element, 'styleId')
    if (!sourceId) continue
    const type = attr(element, 'type') ?? 'paragraph'
    let id = sourceId
    const canonical = type === 'paragraph' && /^(1|true|on)$/.test(attr(element, 'default') ?? '')
      ? DEFAULT_PARAGRAPH_STYLE_ID
      : BUILTIN_BY_NAME.get((val(child(element, 'w:name')) ?? '').toLowerCase())
    if (canonical && canonical !== sourceId && !taken.has(canonical)) {
      id = canonical
      taken.add(canonical)
    }
    result.ids.set(sourceId, id)
  }
  const mapId = (value: string | null) => value === null ? null : result.ids.get(value) ?? value
  for (const element of elements) {
    const sourceId = attr(element, 'styleId')
    const rawType = attr(element, 'type') ?? 'paragraph'
    if (!sourceId || !STYLE_TYPES.has(rawType)) continue
    const id = result.ids.get(sourceId)!
    const paragraphProps = readParagraphProps(child(element, 'w:pPr'), theme)
    const runProps = readRunProps(child(element, 'w:rPr'), theme)
    const tblPr = child(element, 'w:tblPr')
    const conditions: DocxStyle['conditions'] = {}
    if (rawType === 'table') {
      conditions.wholeTable = cellFormat(element, theme)
      for (const conditional of kids(element, 'w:tblStylePr')) {
        const type = attr(conditional, 'type') as TableCondition | null
        if (type && (TABLE_CONDITIONS as readonly string[]).includes(type)) conditions[type] = cellFormat(conditional, theme)
      }
    }
    const name = val(child(element, 'w:name')) ?? sourceId
    const builtin = BUILTIN_STYLES[id]
    result.styles.set(id, {
      id,
      sourceId,
      type: rawType as DocxStyle['type'],
      // Built-in styles keep Pulpo's display names, which the editor translates.
      name: builtin && BUILTIN_BY_NAME.get(name.toLowerCase()) === id ? builtin.name : name,
      basedOn: mapId(val(child(element, 'w:basedOn'))),
      next: mapId(val(child(element, 'w:next'))),
      primary: child(element, 'w:qFormat') !== null,
      order: intAttr(child(element, 'w:uiPriority'), 'val'),
      paragraph: paragraphProps.props,
      run: runProps.props,
      characterStyle: mapId(runProps.styleId),
      numId: paragraphProps.numId,
      level: paragraphProps.level,
      tableBorders: readBorders(child(tblPr, 'w:tblBorders'), theme),
      cellPadding: readCellMargins(child(tblPr, 'w:tblCellMar')),
      conditions,
      rowBand: Math.max(1, intAttr(child(tblPr, 'w:tblStyleRowBandSize'), 'val') ?? 1),
      colBand: Math.max(1, intAttr(child(tblPr, 'w:tblStyleColBandSize'), 'val') ?? 1),
    })
    if (/^(1|true|on)$/.test(attr(element, 'default') ?? '')) {
      if (rawType === 'table') result.defaultTableStyle = id
      else if (rawType === 'character') result.defaultCharacterStyle = id
    }
  }
  return result
}

/** A style and its `basedOn` ancestors, nearest first (cycles and missing styles end it). */
export function styleChain(styles: DocxStyles, id: string | null | undefined): DocxStyle[] {
  const chain: DocxStyle[] = []
  const seen = new Set<string>()
  let current = id
  while (current && !seen.has(current) && chain.length < 32) {
    seen.add(current)
    const style = styles.styles.get(current)
    if (!style) break
    chain.push(style)
    current = style.basedOn
  }
  return chain
}

/** The table style chain's merged conditional formats (nearest style wins per condition and property). */
export function tableConditions(styles: DocxStyles, id: string | null): Partial<Record<TableCondition, CellFormat>> {
  const merged: Partial<Record<TableCondition, CellFormat>> = {}
  for (const style of styleChain(styles, id).reverse()) {
    for (const [condition, format] of Object.entries(style.conditions) as [TableCondition, CellFormat][]) {
      const base = merged[condition]
      merged[condition] = base ? {
        paragraph: mergeProps(base.paragraph, format.paragraph),
        run: mergeProps(base.run, format.run),
        shading: format.shading ?? base.shading,
        borders: format.borders ? { ...base.borders, ...format.borders } : base.borders,
        verticalAlign: format.verticalAlign ?? base.verticalAlign,
      } : format
    }
  }
  return merged
}

/** The Docs-model style for an imported one (own properties; inheritance stays with `basedOn`). */
export function toDocumentStyle(style: DocxStyle, numberingList: (numId: string) => string | null): DocumentStyle | null {
  if (style.type === 'numbering') return null
  const paragraph: ParagraphProps = { ...style.paragraph }
  if (style.numId !== null) {
    const listId = numberingList(style.numId)
    if (listId) {
      paragraph.listId = listId
      paragraph.listLevel = style.level ?? 0
    }
  }
  const run: RunProps = { ...style.run }
  delete (run as ImportedRunProps).hidden
  const document: DocumentStyle = { id: style.id, name: style.name, type: style.type, paragraph, run }
  if (style.basedOn && style.basedOn !== style.id) document.basedOn = style.basedOn
  if (style.next) document.next = style.next
  if (BUILTIN_STYLES[style.id]) document.builtin = true
  if (style.primary) document.primary = true
  if (style.order !== null) document.order = style.order
  if (style.type === 'table') {
    const table: TableStyleProps = {}
    if (style.tableBorders) table.borders = style.tableBorders
    if (style.cellPadding) table.cellPadding = style.cellPadding
    if (Object.keys(table).length) document.table = table
    // A table style's paragraph and run formatting is flattened onto the cells' paragraphs.
    document.paragraph = {}
    document.run = {}
  }
  return document
}

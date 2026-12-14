/**
 * Bounded, paginated structured proposal diffs for reviewing spreadsheet and presentation
 * Suggest-mode changes (`GET /api/file-changes/:changeId/diff`).
 */
import { and, eq } from 'drizzle-orm'
import type {
  FileChangeProposalDiff,
  FileChangeStatus,
  PresentationSlideDiff,
  SpreadsheetCellDiff,
  SpreadsheetStructuralDiff,
} from '@pulpo/contracts'
import {
  canonicalJson as canonicalDeckJson,
  diffDecks,
  paragraphText,
  type Deck,
  type Slide,
  type SlideElement,
} from '@pulpo/office/presentation'
import {
  columnName,
  diffWorkbooks,
  normalizeStyle,
  stableStringify,
  styleIdOf,
  type SheetSnapshot,
  type SnapshotCell,
  type WorkbookSnapshot,
} from '@pulpo/office/spreadsheet'
import { db } from '../../database/client.js'
import { fileChanges, fileNodes } from '../../database/schema.js'
import { AppError, notFound } from '../../lib/errors.js'
import { docKindOf } from '../doc-kinds.js'
import { hasVersion, isDocProposal, loadDocSnapshot, parseDocChangeState } from './versions.js'

const MAX_DIFF_VALUE_LENGTH = 500
const MAX_DIFF_LIMIT = 200
const DEFAULT_DIFF_LIMIT = 100
const MAX_SLIDE_CHANGES = 50

function truncate(text: string, max = MAX_DIFF_VALUE_LENGTH): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`
}

function formatCellValue(cell: SnapshotCell | undefined): string | null {
  if (!cell) return null
  if (cell.content) {
    if (cell.content.f !== undefined) return truncate(`=${cell.content.f}`)
    if (cell.content.v !== undefined) {
      if (cell.content.v === null) return null
      return truncate(String(cell.content.v))
    }
  }
  const tags: string[] = []
  if (cell.style) tags.push('formatted')
  if (cell.note?.text) tags.push(`note: ${cell.note.text}`)
  if (cell.link?.url || cell.link?.location) tags.push(`link: ${cell.link.url ?? cell.link.location}`)
  return tags.length ? truncate(`[${tags.join(', ')}]`) : null
}

function canonicalCellSig(cell: SnapshotCell | undefined, styles: WorkbookSnapshot['styles']): string {
  if (!cell) return ''
  const rawStyle = cell.style ? styles[cell.style] : undefined
  const norm = rawStyle ? normalizeStyle(rawStyle) : null
  const styleId = norm ? styleIdOf(norm) : undefined
  if (!cell.content && !styleId && !cell.note?.text && !cell.link) return ''
  return stableStringify({
    ...(cell.content ? { c: cell.content } : {}),
    ...(styleId ? { s: styleId } : {}),
    ...(cell.note?.text ? { n: cell.note } : {}),
    ...(cell.link ? { l: cell.link } : {}),
  })
}

function matchSheetIndices(baseSheets: readonly SheetSnapshot[], propSheets: readonly SheetSnapshot[]): Map<number, number> {
  const propToBase = new Map<number, number>()
  const usedBase = new Set<number>()
  for (let pi = 0; pi < propSheets.length; pi++) {
    const id = propSheets[pi]!.id
    if (!id) continue
    const bi = baseSheets.findIndex((s, i) => !usedBase.has(i) && s.id === id)
    if (bi >= 0) { propToBase.set(pi, bi); usedBase.add(bi) }
  }
  for (let pi = 0; pi < propSheets.length; pi++) {
    if (propToBase.has(pi)) continue
    const bi = baseSheets.findIndex((s, i) => !usedBase.has(i) && s.name === propSheets[pi]!.name)
    if (bi >= 0) { propToBase.set(pi, bi); usedBase.add(bi) }
  }
  for (let pi = 0; pi < propSheets.length; pi++) {
    if (propToBase.has(pi)) continue
    const lower = propSheets[pi]!.name.toLocaleUpperCase('en-US')
    const bi = baseSheets.findIndex((s, i) => !usedBase.has(i) && s.name.toLocaleUpperCase('en-US') === lower)
    if (bi >= 0) { propToBase.set(pi, bi); usedBase.add(bi) }
  }
  const unmatchedProp = propSheets.map((_, i) => i).filter((i) => !propToBase.has(i))
  const unmatchedBase = baseSheets.map((_, i) => i).filter((i) => !usedBase.has(i))
  if (unmatchedProp.length === 1 && unmatchedBase.length === 1 && propSheets.length === baseSheets.length) {
    propToBase.set(unmatchedProp[0]!, unmatchedBase[0]!)
  }
  return propToBase
}

export function computeSpreadsheetProposalDiff(
  meta: { changeId: string; nodeId: string; name: string; status: FileChangeStatus },
  base: WorkbookSnapshot,
  proposed: WorkbookSnapshot,
  pagination: { offset: number; limit: number },
): Extract<FileChangeProposalDiff, { kind: 'spreadsheet' }> {
  const summary = diffWorkbooks(base, proposed)
  const matched = matchSheetIndices(base.sheets, proposed.sheets)
  const matchedBase = new Set(matched.values())
  const cells: SpreadsheetCellDiff[] = []
  const structural: SpreadsheetStructuralDiff[] = []

  if (summary.reorderedSheets) {
    structural.push({ kind: 'sheets_reordered' })
  }
  for (let bi = 0; bi < base.sheets.length; bi++) {
    if (!matchedBase.has(bi)) structural.push({ kind: 'sheet_removed', sheet: base.sheets[bi]!.name })
  }

  for (let pi = 0; pi < proposed.sheets.length; pi++) {
    const propSheet = proposed.sheets[pi]!
    const bi = matched.get(pi)
    if (bi === undefined) {
      structural.push({ kind: 'sheet_added', sheet: propSheet.name })
      for (const cell of propSheet.cells) {
        const after = formatCellValue(cell)
        if (after !== null) {
          cells.push({ sheet: propSheet.name, cell: `${columnName(cell.col)}${cell.row + 1}`, before: null, after })
        }
      }
      continue
    }
    const baseSheet = base.sheets[bi]!
    if (baseSheet.name !== propSheet.name) {
      structural.push({ kind: 'sheet_renamed', sheet: propSheet.name, detail: `${baseSheet.name} → ${propSheet.name}` })
    }
    const baseMap = new Map(baseSheet.cells.map((c) => [`${c.row}:${c.col}`, c]))
    const propMap = new Map(propSheet.cells.map((c) => [`${c.row}:${c.col}`, c]))
    const allCoords = new Set([...baseMap.keys(), ...propMap.keys()])
    const sheetDiffs: Array<{ row: number; col: number; diff: SpreadsheetCellDiff }> = []
    for (const key of allCoords) {
      const b = baseMap.get(key)
      const p = propMap.get(key)
      if (canonicalCellSig(b, base.styles) === canonicalCellSig(p, proposed.styles)) continue
      const row = p?.row ?? b!.row
      const col = p?.col ?? b!.col
      sheetDiffs.push({
        row,
        col,
        diff: {
          sheet: propSheet.name,
          cell: `${columnName(col)}${row + 1}`,
          before: formatCellValue(b),
          after: formatCellValue(p),
        },
      })
    }
    sheetDiffs.sort((a, b) => a.row - b.row || a.col - b.col)
    for (const item of sheetDiffs) cells.push(item.diff)

    const details: string[] = []
    if (baseSheet.frozenRows !== propSheet.frozenRows || baseSheet.frozenCols !== propSheet.frozenCols) {
      details.push(`frozen panes (${propSheet.frozenRows} rows, ${propSheet.frozenCols} cols)`)
    }
    if (stableStringify(baseSheet.filter) !== stableStringify(propSheet.filter)) details.push('filter')
    if (stableStringify(baseSheet.sort) !== stableStringify(propSheet.sort)) details.push('sort')
    if (stableStringify(baseSheet.merges) !== stableStringify(propSheet.merges)) details.push('merged cells')
    if (stableStringify(baseSheet.rows) !== stableStringify(propSheet.rows) || stableStringify(baseSheet.cols) !== stableStringify(propSheet.cols)) {
      details.push('row/column sizing')
    }
    if (stableStringify(baseSheet.protection) !== stableStringify(propSheet.protection)) details.push('sheet protection')
    if (stableStringify(baseSheet.conditionalFormats.map(({ id: _i, ...r }) => r)) !== stableStringify(propSheet.conditionalFormats.map(({ id: _i, ...r }) => r))) {
      details.push('conditional formatting')
    }
    if (stableStringify(baseSheet.validations.map(({ id: _i, ...r }) => r)) !== stableStringify(propSheet.validations.map(({ id: _i, ...r }) => r))) {
      details.push('data validation')
    }
    if (details.length) {
      structural.push({ kind: 'sheet_structure', sheet: propSheet.name, detail: details.join(', ') })
    }
  }

  if (
    stableStringify(base.names.map(({ scope: _s, ...r }) => ({ ...r, ref: r.ref.replace(/^=+/, '') })))
    !== stableStringify(proposed.names.map(({ scope: _s, ...r }) => ({ ...r, ref: r.ref.replace(/^=+/, '') })))
    || stableStringify(base.protection) !== stableStringify(proposed.protection)
  ) {
    structural.push({ kind: 'workbook_structure' })
  }

  const totalCells = cells.length
  const sliced = cells.slice(pagination.offset, pagination.offset + pagination.limit)
  return {
    kind: 'spreadsheet',
    ...meta,
    stats: {
      changedCells: summary.changedCells,
      changedSheets: summary.changedSheets,
      addedSheets: summary.addedSheets,
      deletedSheets: summary.deletedSheets,
      touchedSheets: summary.touchedSheets,
      structuralChanges: summary.structuralChanges,
      reorderedSheets: summary.reorderedSheets,
    },
    cells: sliced,
    structural,
    totalCells,
    offset: pagination.offset,
    limit: pagination.limit,
    hasMore: pagination.offset + sliced.length < totalCells,
  }
}

function elementText(el: SlideElement): string {
  if (el.type === 'shape' && el.text) {
    return el.text.paragraphs.map((p) => paragraphText(p).trim()).filter(Boolean).join(' ')
  }
  if (el.type === 'table') {
    return el.rows.flatMap((r) => r.cells.map((c) => c.text.paragraphs.map((p) => paragraphText(p).trim()).join(' '))).filter(Boolean).join(' | ')
  }
  if (el.type === 'group') {
    return el.children.map(elementText).filter(Boolean).join(' ')
  }
  return ''
}

function slideTitle(slide: Slide): string | null {
  for (const el of slide.elements) {
    if (el.type === 'shape' && el.placeholder && (el.placeholder.type === 'title' || el.placeholder.type === 'ctrTitle')) {
      const text = elementText(el)
      if (text) return truncate(text, 120)
    }
  }
  for (const el of slide.elements) {
    const text = elementText(el)
    if (text) return truncate(text, 120)
  }
  return null
}

function matchSlidesById(baseSlides: readonly Slide[], propSlides: readonly Slide[]): Map<number, number> {
  const propToBase = new Map<number, number>()
  const usedBase = new Set<number>()
  for (let pi = 0; pi < propSlides.length; pi++) {
    const p = propSlides[pi]!
    const bi = baseSlides.findIndex((b, i) => !usedBase.has(i) && ((p.sldId !== undefined && b.sldId === p.sldId) || b.id === p.id))
    if (bi >= 0) { propToBase.set(pi, bi); usedBase.add(bi) }
  }
  return propToBase
}

function describeSlideEdits(base: Slide, proposed: Slide): string[] {
  const changes: string[] = []
  const baseById = new Map(base.elements.map((e) => [e.id, e]))
  const propById = new Map(proposed.elements.map((e) => [e.id, e]))
  for (const propEl of proposed.elements) {
    const baseEl = baseById.get(propEl.id)
    if (!baseEl) {
      const text = elementText(propEl)
      changes.push(text ? `Added ${propEl.type}: "${truncate(text, 100)}"` : `Added ${propEl.type} (${propEl.name || propEl.id})`)
      continue
    }
    const { z: _bz, extra: _be, extraRels: _ber, ...bRest } = baseEl
    const { z: _pz, extra: _pe, extraRels: _per, ...pRest } = propEl
    if (canonicalDeckJson(bRest) === canonicalDeckJson(pRest)) continue
    const bText = elementText(baseEl)
    const pText = elementText(propEl)
    if (bText !== pText) {
      changes.push(`Text: "${truncate(bText, 80)}" → "${truncate(pText, 80)}"`)
    } else {
      changes.push(`Updated ${propEl.type} (${propEl.name || propEl.id})`)
    }
  }
  for (const baseEl of base.elements) {
    if (!propById.has(baseEl.id)) {
      const text = elementText(baseEl)
      changes.push(text ? `Removed ${baseEl.type}: "${truncate(text, 100)}"` : `Removed ${baseEl.type} (${baseEl.name || baseEl.id})`)
    }
  }
  const baseNotes = (base.notes?.paragraphs ?? []).map((p) => paragraphText(p).trim()).filter(Boolean).join(' ')
  const propNotes = (proposed.notes?.paragraphs ?? []).map((p) => paragraphText(p).trim()).filter(Boolean).join(' ')
  if (baseNotes !== propNotes) {
    changes.push(`Speaker notes updated`)
  }
  if (canonicalDeckJson(base.background) !== canonicalDeckJson(proposed.background)) changes.push('Background updated')
  if (Boolean(base.hidden) !== Boolean(proposed.hidden)) changes.push(proposed.hidden ? 'Slide hidden' : 'Slide shown')
  if (canonicalDeckJson(base.transition) !== canonicalDeckJson(proposed.transition)) changes.push('Transition updated')
  return changes.slice(0, MAX_SLIDE_CHANGES)
}

export function computePresentationProposalDiff(
  meta: { changeId: string; nodeId: string; name: string; status: FileChangeStatus },
  base: Deck,
  proposed: Deck,
  pagination: { offset: number; limit: number },
): Extract<FileChangeProposalDiff, { kind: 'presentation' }> {
  const summary = diffDecks(base, proposed)
  const matched = matchSlidesById(base.slides, proposed.slides)
  const matchedBase = new Set(matched.values())
  const slides: PresentationSlideDiff[] = []

  for (let pi = 0; pi < proposed.slides.length; pi++) {
    const propSlide = proposed.slides[pi]!
    const bi = matched.get(pi)
    if (bi === undefined) {
      const textSummary = propSlide.elements.map(elementText).filter(Boolean).slice(0, 5).map((t) => truncate(t, 120))
      slides.push({
        slideNumber: pi + 1,
        title: slideTitle(propSlide),
        status: 'added',
        changes: textSummary.length ? textSummary : ['New slide'],
      })
      continue
    }
    const baseSlide = base.slides[bi]!
    const edits = describeSlideEdits(baseSlide, propSlide)
    const moved = bi !== pi
    if (edits.length > 0) {
      if (moved) edits.push(`Moved from slide ${bi + 1} to slide ${pi + 1}`)
      slides.push({
        slideNumber: pi + 1,
        title: slideTitle(propSlide) ?? slideTitle(baseSlide),
        status: 'edited',
        changes: edits,
      })
    } else if (moved && summary.reordered) {
      slides.push({
        slideNumber: pi + 1,
        title: slideTitle(propSlide),
        status: 'reordered',
        changes: [`Moved from slide ${bi + 1} to slide ${pi + 1}`],
      })
    }
  }

  for (let bi = 0; bi < base.slides.length; bi++) {
    if (matchedBase.has(bi)) continue
    const baseSlide = base.slides[bi]!
    slides.push({
      slideNumber: bi + 1,
      title: slideTitle(baseSlide),
      status: 'removed',
      changes: ['Slide removed'],
    })
  }

  const totalSlides = slides.length
  const sliced = slides.slice(pagination.offset, pagination.offset + pagination.limit)
  return {
    kind: 'presentation',
    ...meta,
    stats: {
      modifiedSlides: summary.modifiedSlides,
      addedSlides: summary.addedSlides,
      deletedSlides: summary.deletedSlides,
      reordered: summary.reordered,
    },
    slides: sliced,
    totalSlides,
    offset: pagination.offset,
    limit: pagination.limit,
    hasMore: pagination.offset + sliced.length < totalSlides,
  }
}

/**
 * Owner-authorized structured proposal diff computed from a pending/retained spreadsheet or
 * presentation proposal's `before` and `after` snapshots (`GET /api/file-changes/:changeId/diff`).
 */
export async function getFileChangeProposalDiff(
  userId: string,
  changeId: string,
  options: { offset?: number; limit?: number } = {},
): Promise<FileChangeProposalDiff> {
  const offset = Math.max(0, Math.floor(options.offset ?? 0))
  const limit = Math.max(1, Math.min(MAX_DIFF_LIMIT, Math.floor(options.limit ?? DEFAULT_DIFF_LIMIT)))

  const [row] = await db.select({ change: fileChanges, node: fileNodes }).from(fileChanges)
    .innerJoin(fileNodes, eq(fileNodes.id, fileChanges.nodeId))
    .where(and(eq(fileChanges.id, changeId), eq(fileChanges.userId, userId)))
    .limit(1)
  if (!row) throw notFound('Change')

  const { change, node } = row
  if (change.kind !== 'update' || node.kind !== 'doc' || !isDocProposal(change.after)) {
    throw new AppError(400, 'file_change_no_diff', 'This change does not have a structured proposal diff')
  }
  const kind = docKindOf(node)
  if (kind !== 'spreadsheet' && kind !== 'presentation') {
    throw new AppError(400, 'file_change_no_diff', 'Structured proposal diffs are only available for spreadsheets and presentations')
  }
  const beforeState = parseDocChangeState(change.before)
  const afterState = parseDocChangeState(change.after)
  if (
    !beforeState
    || !afterState
    || !await hasVersion(db, beforeState.snapshot.objectKey)
    || !await hasVersion(db, afterState.snapshot.objectKey)
  ) {
    throw new AppError(409, 'file_suggestion_stale', `The diff snapshots for "${node.name}" are no longer available`)
  }

  const meta = {
    changeId: change.id,
    nodeId: node.id,
    name: node.name,
    status: change.status as FileChangeStatus,
  }
  if (kind === 'spreadsheet') {
    const [base, proposed] = await Promise.all([
      loadDocSnapshot<WorkbookSnapshot>(beforeState.snapshot.objectKey, { expectedChecksum: beforeState.snapshot.checksum }),
      loadDocSnapshot<WorkbookSnapshot>(afterState.snapshot.objectKey, { expectedChecksum: afterState.snapshot.checksum }),
    ])
    return computeSpreadsheetProposalDiff(meta, base, proposed, { offset, limit })
  }
  const [base, proposed] = await Promise.all([
    loadDocSnapshot<Deck>(beforeState.snapshot.objectKey, { expectedChecksum: beforeState.snapshot.checksum }),
    loadDocSnapshot<Deck>(afterState.snapshot.objectKey, { expectedChecksum: afterState.snapshot.checksum }),
  ])
  return computePresentationProposalDiff(meta, base, proposed, { offset, limit })
}

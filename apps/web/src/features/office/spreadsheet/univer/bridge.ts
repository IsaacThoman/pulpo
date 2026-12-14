/**
 * Univer ↔ the workbook model (Yjs).
 *
 * Local (Univer → model): every mutation Univer executes for this client (not ones the bridge
 * applies from remote changes) marks what it touched; a microtask later the bridge reads the
 * resulting Univer state for those places and writes the differences into the model in one
 * transaction (origin: the bridge). Reading state rather than translating mutation params makes
 * paste, fill, sort, find & replace, and plugin commands all reduce to "these places changed".
 * Grid structure is the exception: inserting or deleting rows and columns must change the
 * model's id arrays (so concurrent edits stay on their rows), so pending marks are flushed just
 * before such a mutation and the structural edit is replayed on the model before later marks.
 *
 * Remote (model → Univer): changes from other origins (peers, agents, undo) are collected per
 * transaction and applied as Univer mutations with `fromCollab`, which recalculates formulas but
 * never pushes onto Univer's undo stack nor echoes back.
 *
 * Undo is a `Y.UndoManager` over this client's writes, so undo never reverts a collaborator's
 * newer edit; Univer's own undo stack is disabled for the workbook.
 */
import * as Y from 'yjs'
import {
  BooleanNumber,
  CommandType,
  ICommandService,
  IUndoRedoService,
  IUniverInstanceService,
  UniverInstanceType,
  mergeWorksheetSnapshotWithDefault,
  type ICellData,
  type ICommandInfo,
  type IExecutionOptions,
  type IRange,
  type IStyleData,
  type Nullable,
  type Univer,
  type Workbook as UniverWorkbook,
  type Worksheet,
} from '@univerjs/core'
import { FormulaDataModel, IDefinedNamesService } from '@univerjs/engine-formula'
import { MarkDirtyRowAutoHeightOperation, SCOPE_WORKBOOK_VALUE_DEFINED_NAME } from '@univerjs/sheets'
import {
  SHEET_FIELDS,
  SPREADSHEET_ROOTS,
  Workbook,
  createSheetMap,
  definedNameKey,
  deleteColumns,
  deleteRows,
  insertColumns,
  insertRows,
  normalizeColor,
  normalizeContent,
  stableStringify,
  type CellStyle,
  type DefinedName,
  type RowMeta,
  type Sheet,
  type SheetAxes,
  type SheetState,
  type SortState,
} from '@pulpo/office/spreadsheet'
import { contentFromUniver, contentToUniver, gridLink, modelLink, styleFromUniver, styleToUniver } from './convert'
import { IGNORED_MUTATIONS, SYNCED_MUTATIONS } from './mutations'
import { PLUGIN_SYNCS, pluginForMutation, type PluginSync, type SheetAssets } from './plugins'
import { WORKBOOK_UNIT_ID, calculationSettings, freezeToUniver, hiddenState, sheetToUniver } from './snapshot'

const same = (a: unknown, b: unknown) => stableStringify(a ?? null) === stableStringify(b ?? null)

/** Beyond this many cells a dirty region is re-read whole (scanning the sheet's cells). */
const MAX_TRACKED_CELLS = 50_000

type AxisSet = Set<number> | 'all'

interface SheetDirty {
  cells: Set<string> | 'all'
  rows: AxisSet
  cols: AxisSet
  meta: boolean
  sizeChanged: boolean
  merges: boolean
  plugins: Set<string>
  sort?: SortState
}

type StructuralOp = { sheetId: string; axis: 'row' | 'column'; kind: 'insert' | 'remove'; index: number; count: number }

/** What a remote transaction changed in one sheet. */
interface RemoteSheet {
  meta: Set<string>
  cells: Set<string>
  rowMeta: Set<string>
  colMeta: Set<string>
  merges: boolean
  plugins: Set<string>
  rowsDelta: Array<{ insert?: unknown[]; delete?: number; retain?: number }> | null
  colsDelta: Array<{ insert?: unknown[]; delete?: number; retain?: number }> | null
}

export interface BridgeStats {
  localFlushes: number
  remoteBatches: number
  /** Mutation ids seen locally that the bridge neither syncs nor ignores. */
  unsynced: Record<string, number>
  errors: string[]
}

export interface BridgeOptions {
  readOnly?: boolean
  onNotice?: (message: string) => void
  /** A remote change could not be applied (Univer and the model may now differ). */
  onError?: (error: unknown) => void
  /** Undo/redo availability changed. */
  onHistory?: (state: { canUndo: boolean; canRedo: boolean }) => void
  /** Called after undo/redo with the place it changed, to select it. */
  onRestoreSelection?: (place: SelectionMeta) => void
  /** Where the user is, recorded with each undo step. */
  getSelection?: () => SelectionMeta | null
  /** The document's image assets (images are not synced without it). */
  assets?: SheetAssets
}

export interface SelectionMeta {
  sheetId: string
  range: IRange
}

/** Origin for writes made through the model by Pulpo's own UI (charts, sheet settings, …). */
export class LocalModelOrigin {}

export class SheetBridge {
  readonly unitId = WORKBOOK_UNIT_ID
  /** Identifies this bridge to Univer components (charts) rendered outside React's tree. */
  readonly hostId = `sheet-${Math.random().toString(36).slice(2)}`
  /** The model, writing with this bridge as origin (ignored by the remote path). */
  readonly model: Workbook
  /** Writes from Pulpo's UI that Univer must also show: applied through the remote path, undoable. */
  readonly localOrigin = new LocalModelOrigin()
  readonly localModel: Workbook
  readonly undoManager: Y.UndoManager
  readonly stats: BridgeStats = { localFlushes: 0, remoteBatches: 0, unsynced: {}, errors: [] }

  private readonly nativeHistory: IUndoRedoService
  private readonly commands: ICommandService
  private readonly instances: IUniverInstanceService
  private readonly formulaData: FormulaDataModel
  private readonly definedNames: IDefinedNamesService
  private readonly disposers: Array<() => void> = []
  private readonly axesCache = new Map<string, SheetAxes>()
  private dirty = new Map<string, SheetDirty>()
  private structural: StructuralOp[] = []
  private sheetsDirty = false
  private calculationDirty = false
  private namesDirty = false
  private formulasDirty = false
  private flushScheduled = false
  private applyingRemote = 0
  private remote: { sheets: Map<string, RemoteSheet>; sheetList: boolean; names: boolean; calculation: boolean; defaultFont: boolean } | null = null
  private measurementId = 0
  private disposed = false

  get assets(): SheetAssets | undefined {
    return this.options.assets
  }

  get isDisposed(): boolean {
    return this.disposed
  }

  readonly univer: Univer
  readonly doc: Y.Doc
  private readonly options: BridgeOptions

  constructor(univer: Univer, doc: Y.Doc, options: BridgeOptions = {}) {
    this.univer = univer
    this.doc = doc
    this.options = options
    this.model = new Workbook(doc, { origin: this })
    this.localModel = new Workbook(doc, { origin: this.localOrigin })
    const injector = univer.__getInjector()
    this.commands = injector.get(ICommandService)
    this.instances = injector.get(IUniverInstanceService)
    this.formulaData = injector.get(FormulaDataModel)
    this.definedNames = injector.get(IDefinedNamesService)

    this.nativeHistory = injector.get(IUndoRedoService)
    const push = this.nativeHistory.pushUndoRedo.bind(this.nativeHistory)
    this.nativeHistory.pushUndoRedo = (item) => { if (item.unitID !== this.unitId) push(item) }

    this.undoManager = new Y.UndoManager(
      // Shared `sheetStyles` is an append-only intern table; never track it so one peer's undo
      // cannot delete a style definition still referenced by another peer's cells.
      [doc.getMap(SPREADSHEET_ROOTS.workbook), doc.getArray(SPREADSHEET_ROOTS.sheetOrder), doc.getMap(SPREADSHEET_ROOTS.sheets)],
      // Steps are cut at each top-level command (see `beforeCommand`), not by time.
      { trackedOrigins: new Set([this, this.localOrigin]), captureTimeout: 2 ** 31 - 1 },
    )
    const history = () => this.options.onHistory?.({ canUndo: this.undoManager.canUndo(), canRedo: this.undoManager.canRedo() })
    this.undoManager.on('stack-item-added', (event: { stackItem: { meta: Map<string, unknown> }; type: 'undo' | 'redo' }) => {
      if (!event.stackItem.meta.has('selection')) event.stackItem.meta.set('selection', this.options.getSelection?.() ?? null)
      history()
    })
    this.undoManager.on('stack-item-popped', (event: { stackItem: { meta: Map<string, unknown> } }) => {
      const place = event.stackItem.meta.get('selection') as SelectionMeta | null | undefined
      if (place) queueMicrotask(() => { if (!this.disposed) this.options.onRestoreSelection?.(place) })
      history()
    })
    this.undoManager.on('stack-cleared', history)

    // Eagerly seed axesCache from the mounted workbook so pending local edits always resolve
    // against pre-remote axes if a remote structural delta arrives before flush().
    for (const sheet of this.model.sheets()) this.axesCache.set(sheet.id, sheet.axes())

    const before = this.commands.beforeCommandExecuted((info, options) => this.beforeCommand(info, options))
    const after = this.commands.onCommandExecuted((info, options) => this.afterCommand(info, options))
    this.disposers.push(() => before.dispose(), () => after.dispose())

    const roots = [doc.getMap(SPREADSHEET_ROOTS.workbook), doc.getArray(SPREADSHEET_ROOTS.sheetOrder), doc.getMap(SPREADSHEET_ROOTS.sheets)] as Y.AbstractType<unknown>[]
    const observe = (events: Array<Y.YEvent<Y.AbstractType<unknown>>>, transaction: Y.Transaction) => {
      if (transaction.origin === this) return
      try {
        this.collectRemote(events)
      } catch (error) {
        this.fail(error)
      }
    }
    for (const root of roots) {
      root.observeDeep(observe)
      this.disposers.push(() => root.unobserveDeep(observe))
    }
    const afterTransaction = (transaction: Y.Transaction) => {
      if (transaction.origin === this || !this.remote) return
      const remote = this.remote
      this.remote = null
      this.applyRemote(remote)
    }
    doc.on('afterTransaction', afterTransaction)
    this.disposers.push(() => doc.off('afterTransaction', afterTransaction))
    this.disposers.push(() => this.undoManager.destroy())
  }

  dispose(): void {
    if (this.disposed) return
    this.flush()
    this.disposed = true
    for (const dispose of this.disposers.splice(0)) {
      try {
        dispose()
      } catch {
        // Univer may already be gone.
      }
    }
  }

  // Univer access ----------------------------------------------------------------------------

  workbook(): Nullable<UniverWorkbook> {
    return this.instances.getUnit<UniverWorkbook>(this.unitId, UniverInstanceType.UNIVER_SHEET)
  }

  worksheet(sheetId: string): Nullable<Worksheet> {
    return this.workbook()?.getSheetBySheetId(sheetId)
  }

  sheet(sheetId: string): Sheet | null {
    return this.model.sheet(sheetId)
  }

  /** The sheet's row/column ids, cached until its grid changes. */
  axes(sheetId: string): SheetAxes | null {
    const cached = this.axesCache.get(sheetId)
    if (cached) return cached
    const sheet = this.sheet(sheetId)
    if (!sheet) return null
    const axes = sheet.axes()
    this.axesCache.set(sheetId, axes)
    return axes
  }

  /** Runs a Univer mutation as a remote change: recalculated, never undoable, never echoed. */
  exec(id: string, params: object): boolean {
    if (this.disposed) return false
    this.applyingRemote++
    try {
      return this.commands.syncExecuteCommand(id, params, { fromCollab: true }) as boolean
    } finally {
      this.applyingRemote--
    }
  }

  // Undo -------------------------------------------------------------------------------------

  /** Ends the current undo step: the next change starts a new one. */
  cutUndoStep(): void {
    this.flush()
    this.undoManager.stopCapturing()
  }

  undo(): void {
    this.cutUndoStep()
    this.undoManager.undo()
  }

  redo(): void {
    this.cutUndoStep()
    this.undoManager.redo()
  }

  // Local: Univer → model --------------------------------------------------------------------

  private isLocal(info: ICommandInfo, options?: IExecutionOptions): boolean {
    if (this.options.readOnly || this.applyingRemote > 0 || options?.fromCollab || options?.onlyLocal || options?.syncOnly) return false
    const params = info.params as { unitId?: string } | undefined
    return !params?.unitId || params.unitId === this.unitId
  }

  private beforeCommand(info: ICommandInfo, options?: IExecutionOptions): void {
    if (this.disposed) return
    if (info.type === CommandType.COMMAND && !options?.fromCollab && this.commandDepth() <= 1) {
      if (info.id === 'univer.command.undo' || info.id === 'univer.command.redo') {
        if (this.instances.getFocusedUnit()?.getUnitId() === this.unitId) {
          // Some plugins retain the native push method. Never let Univer replay a
          // second edit after Yjs handles the key. Keep the cell editor's own stack.
          this.nativeHistory.clearUndoRedo(this.unitId)
          if (info.id === 'univer.command.undo') this.undo()
          else this.redo()
        }
        return
      }
      // A new user action: what came before is one undo step.
      this.cutUndoStep()
    }
    if (info.type !== CommandType.MUTATION || !this.isLocal(info, options)) return
    const kind = SYNCED_MUTATIONS[info.id]
    if (kind === 'insert-rows' || kind === 'remove-rows' || kind === 'insert-cols' || kind === 'remove-cols' || kind === 'sheets') {
      // Marks made so far refer to the grid before this change: write them now.
      this.flush()
    }
  }

  private commandDepth(): number {
    const stack = (this.commands as unknown as { _commandExecutionStack?: unknown[] })._commandExecutionStack
    return Array.isArray(stack) ? stack.length : 1
  }

  private afterCommand(info: ICommandInfo, options?: IExecutionOptions): void {
    if (this.disposed || !this.isLocal(info, options)) return
    // The reorder mutation contains just the row permutation. Only its parent sort command
    // knows which columns and directions to retain for xlsx export.
    if (info.id === 'sheet.command.sort-range') {
      const { subUnitId, range, orderRules, hasTitle } = info.params as {
        subUnitId: string; range: IRange; orderRules: Array<{ colIndex: number; type: string }>; hasTitle?: boolean
      }
      const axes = this.axes(subUnitId)
      const ref = axes?.toIdRange(range)
      if (axes && ref) {
        const keys = orderRules.flatMap(({ colIndex, type }) => {
          const col = axes.colIds[colIndex]
          return col ? [{ col, descending: type === 'desc' }] : []
        })
        this.sheetDirty(subUnitId).sort = { range: ref, keys, header: Boolean(hasTitle) }
        this.scheduleFlush()
      }
    }
    if (info.type !== CommandType.MUTATION) return
    try {
      this.markLocal(info.id, (info.params ?? {}) as Record<string, any>)
    } catch (error) {
      this.fail(error)
    }
    this.scheduleFlush()
  }

  private scheduleFlush(): void {
    if (this.flushScheduled) return
    this.flushScheduled = true
    queueMicrotask(() => this.flush())
  }

  private sheetDirty(sheetId: string): SheetDirty {
    let dirty = this.dirty.get(sheetId)
    if (!dirty) this.dirty.set(sheetId, dirty = { cells: new Set(), rows: new Set(), cols: new Set(), meta: false, sizeChanged: false, merges: false, plugins: new Set() })
    return dirty
  }

  private markCells(sheetId: string, range: IRange): void {
    const dirty = this.sheetDirty(sheetId)
    if (dirty.cells === 'all') return
    const area = (range.endRow - range.startRow + 1) * (range.endColumn - range.startColumn + 1)
    if (area < 0 || dirty.cells.size + area > MAX_TRACKED_CELLS) {
      dirty.cells = 'all'
      return
    }
    for (let row = range.startRow; row <= range.endRow; row++) {
      for (let col = range.startColumn; col <= range.endColumn; col++) dirty.cells.add(`${row}:${col}`)
    }
  }

  private markAxis(sheetId: string, axis: 'rows' | 'cols', start: number, end: number): void {
    const dirty = this.sheetDirty(sheetId)
    const set = dirty[axis]
    if (set === 'all') return
    if (end - start > MAX_TRACKED_CELLS) {
      dirty[axis] = 'all'
      return
    }
    for (let index = start; index <= end; index++) set.add(index)
  }

  private markWholeSheet(sheetId: string): void {
    const dirty = this.sheetDirty(sheetId)
    dirty.cells = 'all'
    dirty.rows = 'all'
    dirty.cols = 'all'
    dirty.meta = true
    dirty.merges = true
    for (const plugin of PLUGIN_SYNCS) dirty.plugins.add(plugin.id)
  }

  private markPositional(sheetId: string): void {
    const dirty = this.sheetDirty(sheetId)
    dirty.merges = true
    for (const plugin of PLUGIN_SYNCS) dirty.plugins.add(plugin.id)
  }

  private markLocal(id: string, params: Record<string, any>): void {
    const kind = SYNCED_MUTATIONS[id]
    if (!kind) {
      if (!(id in IGNORED_MUTATIONS)) this.stats.unsynced[id] = (this.stats.unsynced[id] ?? 0) + 1
      return
    }
    const sheetId: string | undefined = params.subUnitId ?? params.sheetId
    const maxCols = (sid: string) => this.worksheet(sid)?.getMaxColumns() ?? 1
    const maxRows = (sid: string) => this.worksheet(sid)?.getMaxRows() ?? 1
    switch (kind) {
      case 'cells': {
        if (!sheetId) return
        const dirty = this.sheetDirty(sheetId)
        if (dirty.cells === 'all') return
        for (const row of Object.keys(params.cellValue ?? {})) {
          for (const col of Object.keys(params.cellValue[row] ?? {})) {
            if (dirty.cells.size >= MAX_TRACKED_CELLS) {
              dirty.cells = 'all'
              return
            }
            dirty.cells.add(`${row}:${col}`)
          }
        }
        return
      }
      case 'numfmt': {
        if (!sheetId) return
        const ranges: IRange[] = params.ranges ?? Object.values(params.values ?? {}).flatMap((value: any) => value?.ranges ?? [])
        for (const range of ranges) this.markCells(sheetId, range)
        return
      }
      case 'cell':
        if (sheetId && Number.isInteger(params.row) && Number.isInteger(params.col ?? params.column)) {
          this.markCells(sheetId, { startRow: params.row, endRow: params.row, startColumn: params.col ?? params.column, endColumn: params.col ?? params.column })
        }
        return
      case 'insert-rows':
      case 'remove-rows':
      case 'insert-cols':
      case 'remove-cols': {
        if (!sheetId) return
        const range = params.range as IRange
        const rows = kind.endsWith('rows')
        const index = rows ? range.startRow : range.startColumn
        const count = (rows ? range.endRow - range.startRow : range.endColumn - range.startColumn) + 1
        this.structural.push({ sheetId, axis: rows ? 'row' : 'column', kind: kind.startsWith('insert') ? 'insert' : 'remove', index, count })
        this.formulasDirty = true
        this.markPositional(sheetId)
        if (kind === 'insert-rows') {
          this.markCells(sheetId, { startRow: index, endRow: index + count - 1, startColumn: 0, endColumn: maxCols(sheetId) - 1 })
          this.markAxis(sheetId, 'rows', index, index + count - 1)
        } else if (kind === 'insert-cols') {
          this.markCells(sheetId, { startRow: 0, endRow: maxRows(sheetId) - 1, startColumn: index, endColumn: index + count - 1 })
          this.markAxis(sheetId, 'cols', index, index + count - 1)
        }
        return
      }
      case 'move-rows':
      case 'move-cols': {
        if (!sheetId) return
        const source = params.sourceRange as IRange
        const target = params.targetRange as IRange
        const rows = kind === 'move-rows'
        const start = Math.min(rows ? source.startRow : source.startColumn, rows ? target.startRow : target.startColumn)
        const end = Math.max(rows ? source.endRow : source.endColumn, rows ? target.endRow : target.endColumn)
        if (rows) {
          this.markCells(sheetId, { startRow: start, endRow: end, startColumn: 0, endColumn: maxCols(sheetId) - 1 })
          this.markAxis(sheetId, 'rows', start, end)
        } else {
          this.markCells(sheetId, { startRow: 0, endRow: maxRows(sheetId) - 1, startColumn: start, endColumn: end })
          this.markAxis(sheetId, 'cols', start, end)
        }
        this.formulasDirty = true
        this.markPositional(sheetId)
        return
      }
      case 'move-range': {
        const from = params.from?.subUnitId as string | undefined
        const to = params.to?.subUnitId as string | undefined
        if (from) this.markCells(from, params.fromRange)
        if (to) this.markCells(to, params.toRange)
        this.formulasDirty = true
        if (from) this.markPositional(from)
        if (to) this.markPositional(to)
        return
      }
      case 'reorder-range':
        if (sheetId) {
          this.markCells(sheetId, params.range)
          this.markPositional(sheetId)
        }
        return
      case 'rows':
      case 'cols': {
        if (!sheetId) return
        const axis = kind
        const ranges = params.ranges as IRange[] | undefined
        if (ranges) {
          for (const range of ranges) this.markAxis(sheetId, axis, axis === 'rows' ? range.startRow : range.startColumn, axis === 'rows' ? range.endRow : range.endColumn)
        }
        const data = (axis === 'rows' ? params.rowData : params.columnData) as Record<string, unknown> | undefined
        for (const index of Object.keys(data ?? {})) this.markAxis(sheetId, axis, Number(index), Number(index))
        return
      }
      case 'row-count':
      case 'col-count':
        if (sheetId) {
          const dirty = this.sheetDirty(sheetId)
          dirty.meta = true
          dirty.sizeChanged = true
        }
        return
      case 'merges':
        if (sheetId) this.sheetDirty(sheetId).merges = true
        return
      case 'meta':
        if (!sheetId) return
        this.sheetDirty(sheetId).meta = true
        if (id === 'sheet.mutation.set-worksheet-name') this.formulasDirty = true
        return
      case 'sheets':
        this.sheetsDirty = true
        this.formulasDirty = true
        if (id === 'sheet.mutation.insert-sheet' && params.sheet?.id) this.markWholeSheet(params.sheet.id)
        return
      case 'calculation':
        this.calculationDirty = true
        return
      case 'names':
        this.namesDirty = true
        return
      case 'plugin': {
        const plugin = pluginForMutation(id)
        if (!plugin) return
        if (sheetId) this.sheetDirty(sheetId).plugins.add(plugin.id)
        else for (const sheet of this.workbook()?.getSheets() ?? []) this.sheetDirty(sheet.getSheetId()).plugins.add(plugin.id)
        return
      }
    }
  }

  /** Writes pending local changes into the model (one transaction). */
  flush(inRemote = false): void {
    this.flushScheduled = false
    if (this.disposed) return
    if (!this.structural.length && !this.dirty.size && !this.sheetsDirty && !this.calculationDirty && !this.namesDirty && !this.formulasDirty) return
    const workbook = this.workbook()
    if (!workbook) return
    const structural = this.structural
    const dirty = this.dirty
    const sheetsDirty = this.sheetsDirty
    const calculationDirty = this.calculationDirty
    this.calculationDirty = false
    const namesDirty = this.namesDirty
    const formulasDirty = this.formulasDirty
    this.structural = []
    this.dirty = new Map()
    this.sheetsDirty = false
    this.namesDirty = false
    this.formulasDirty = false
    try {
      this.model.transact(() => {
        if (calculationDirty) {
          const { iterativeCalculation, maxIterations, maxChange } = workbook.getCalculationSettings()
          this.model.setCalcSettings({ iterate: iterativeCalculation, iterateCount: maxIterations, iterateDelta: maxChange })
        }
        if (sheetsDirty) this.syncSheetList(workbook)
        for (const op of structural) this.applyStructural(op)
        for (const [sheetId, marks] of dirty) {
          const worksheet = workbook.getSheetBySheetId(sheetId)
          const sheet = this.sheet(sheetId)
          if (!worksheet || !sheet) continue
          if (marks.sizeChanged && !inRemote) this.reconcileSize(worksheet, sheet)
          if (marks.sort) sheet.setSortState(marks.sort)
          if (marks.meta) this.syncMeta(worksheet, sheet)
          if (marks.cells === 'all') this.syncAllCells(workbook, worksheet, sheet)
          else for (const at of marks.cells) {
            const [row, col] = at.split(':').map(Number) as [number, number]
            this.syncCell(workbook, worksheet, sheet, row, col)
          }
          if (marks.rows === 'all' || marks.rows.size) this.syncAxis(workbook, worksheet, sheet, 'rows', marks.rows)
          if (marks.cols === 'all' || marks.cols.size) this.syncAxis(workbook, worksheet, sheet, 'cols', marks.cols)
          if (marks.merges) this.syncMerges(worksheet, sheet)
          for (const pluginId of marks.plugins) this.pluginById(pluginId)?.pull(this, sheetId)
        }
        if (formulasDirty) this.syncFormulas(workbook)
        if (namesDirty || sheetsDirty) this.syncNames()
      })
      this.stats.localFlushes++
    } catch (error) {
      this.fail(error)
    }
  }

  private pluginById(id: string): PluginSync | undefined {
    return PLUGIN_SYNCS.find((plugin) => plugin.id === id)
  }

  private applyStructural(op: StructuralOp): void {
    const sheet = this.sheet(op.sheetId)
    if (!sheet) return
    this.axesCache.delete(op.sheetId)
    if (op.axis === 'row') {
      if (op.kind === 'insert') insertRows(sheet, op.index, op.count, { inheritFormat: 'none' })
      else if (op.index < sheet.rowCount && sheet.rowCount > 1) deleteRows(sheet, op.index, Math.min(op.count, sheet.rowCount - op.index, sheet.rowCount - 1))
    } else if (op.kind === 'insert') insertColumns(sheet, op.index, op.count, { inheritFormat: 'none' })
    else if (op.index < sheet.colCount && sheet.colCount > 1) deleteColumns(sheet, op.index, Math.min(op.count, sheet.colCount - op.index, sheet.colCount - 1))
    this.axesCache.set(op.sheetId, sheet.axes())
  }

  /** Rows or columns added or removed at the end without a structural mutation (row count). */
  private reconcileSize(worksheet: Worksheet, sheet: Sheet): void {
    const rows = worksheet.getMaxRows()
    const cols = worksheet.getMaxColumns()
    let changed = false
    if (rows > sheet.rowCount || cols > sheet.colCount) {
      sheet.ensureSize(rows, cols)
      changed = true
    }
    if (rows < sheet.rowCount && rows > 0) {
      deleteRows(sheet, rows, sheet.rowCount - rows)
      changed = true
    }
    if (cols < sheet.colCount && cols > 0) {
      deleteColumns(sheet, cols, sheet.colCount - cols)
      changed = true
    }
    if (changed) this.axesCache.set(sheet.id, sheet.axes())
  }

  private syncSheetList(workbook: UniverWorkbook): void {
    const order = workbook.getSheetOrders()
    const known = new Set(this.model.sheetIds())
    for (const [index, id] of order.entries()) {
      if (known.has(id)) continue
      const worksheet = workbook.getSheetBySheetId(id)
      if (!worksheet) continue
      this.model.sheetMaps.set(id, createSheetMap({ name: worksheet.getName(), rows: worksheet.getMaxRows(), cols: worksheet.getMaxColumns() }))
      this.model.order.insert(Math.min(index, this.model.order.length), [id])
      const created = this.sheet(id)
      if (created) this.axesCache.set(id, created.axes())
      // Its content is read by the marks `insert-sheet` made (every cell, row, column, plugin).
    }
    for (const id of known) {
      if (order.includes(id)) continue
      try {
        this.model.deleteSheet(id)
      } catch {
        // The model refuses to delete its last visible sheet; Univer refused too.
      }
      this.axesCache.delete(id)
    }
    const current = this.model.sheetIds()
    order.forEach((id, index) => {
      if (current[index] !== id && current.includes(id)) {
        this.model.moveSheet(id, index)
        current.splice(current.indexOf(id), 1)
        current.splice(index, 0, id)
      }
    })
  }

  private syncMeta(worksheet: Worksheet, sheet: Sheet): void {
    const name = worksheet.getName()
    if (name !== sheet.name) {
      try {
        this.model.renameSheet(sheet.id, name)
      } catch {
        // Invalid or duplicate sheet name: keep the model valid and restore Univer's tab name.
        this.exec('sheet.mutation.set-worksheet-name', { unitId: this.unitId, subUnitId: sheet.id, name: sheet.name })
      }
    }
    const config = worksheet.getConfig()
    const state: SheetState = config.hidden === 2 ? 'veryHidden' : config.hidden ? 'hidden' : 'visible'
    if (state !== sheet.state) sheet.setState(state)
    const tab = normalizeColor(config.tabColor)
    if (tab !== sheet.tabColor) sheet.setTabColor(tab)
    const freeze = worksheet.getFreeze()
    const rows = Math.max(0, freeze?.ySplit ?? 0)
    const cols = Math.max(0, freeze?.xSplit ?? 0)
    if (rows !== sheet.frozen.rows || cols !== sheet.frozen.cols) sheet.setFrozen(rows, cols)
    const gridlines = config.showGridlines !== BooleanNumber.FALSE
    if (gridlines !== sheet.showGridlines) sheet.setShowGridlines(gridlines)
  }

  private readCell(workbook: UniverWorkbook, worksheet: Worksheet, row: number, col: number) {
    const raw = worksheet.getCellRaw(row, col)
    let formula: Nullable<string> = raw?.f || null
    if (!formula && raw?.si) formula = this.formulaData.getFormulaStringByCell(row, col, worksheet.getSheetId(), this.unitId)
    const style = raw?.s ? workbook.getStyles().getStyleByCell(raw) : null
    return { raw, formula, style }
  }

  private syncCell(workbook: UniverWorkbook, worksheet: Worksheet, sheet: Sheet, row: number, col: number): void {
    const axes = this.axes(sheet.id)
    const key = axes?.key(row, col)
    if (!key) return
    const { raw, formula, style } = this.readCell(workbook, worksheet, row, col)
    const cells = sheet.mapOf('cells')
    const links = sheet.mapOf('links')
    const formats = sheet.mapOf('formats')
    const previous = cells.get(key) ?? null
    const read = contentFromUniver(raw, formula, previous, this.model.defaultFont())
    const content = normalizeContent(read.content)
    if (!same(content, previous)) {
      if (content) cells.set(key, content)
      else cells.delete(key)
    }
    if (raw?.p && !formula && !content?.r && !read.link) {
      // Plain text Univer keeps as a document (its editor's stamped runs): show it as plain text,
      // so it follows the theme and matches what peers see.
      this.exec('sheet.mutation.set-range-values', { unitId: this.unitId, subUnitId: sheet.id, cellValue: { [row]: { [col]: contentToUniver(content, null) } } })
    }
    const previousLink = links.get(key) ?? null
    // Formula cells can't hold Univer rich text: a link on one (from a file) stays.
    const link = raw?.p
      ? modelLink(sheet, read.link, this.definedNames.getDefinedNameMap(this.unitId) ?? {})
      : same(content, previous) ? previousLink : null
    if (!same(link, previousLink)) {
      if (link) links.set(key, link)
      else links.delete(key)
    }
    const previousStyleId = formats.get(key)
    const previousStyle = this.model.style(previousStyleId)
    const next = styleFromUniver(style as Nullable<IStyleData>, previousStyle)
    const styleId = next ? this.model.internStyle(next) : null
    if (styleId !== (previousStyleId ?? null)) {
      if (styleId) formats.set(key, styleId)
      else formats.delete(key)
    }
  }

  private syncAllCells(workbook: UniverWorkbook, worksheet: Worksheet, sheet: Sheet): void {
    const axes = this.axes(sheet.id)
    if (!axes) return
    const seen = new Set<string>()
    worksheet.getCellMatrix().forValue((row, col) => {
      const key = axes.key(row, col)
      if (!key) return
      seen.add(key)
      this.syncCell(workbook, worksheet, sheet, row, col)
    })
    for (const field of ['cells', 'formats', 'links'] as const) {
      const map = sheet.peekMap(field)
      if (!map) continue
      for (const key of [...map.keys()]) {
        if (seen.has(key) || !axes.position(key)) continue
        // Formula cells with links keep them (see syncCell); everything else Univer doesn't hold goes.
        if (field === 'links' && sheet.getCellByKey(key)?.f !== undefined) continue
        map.delete(key)
      }
    }
  }

  private syncAxis(workbook: UniverWorkbook, worksheet: Worksheet, sheet: Sheet, axis: 'rows' | 'cols', which: AxisSet): void {
    const axes = this.axes(sheet.id)
    if (!axes) return
    const config = worksheet.getConfig()
    const data = (axis === 'rows' ? config.rowData : config.columnData) as Record<number, { h?: number; w?: number; ia?: number; hd?: number; s?: Nullable<IStyleData | string> } | undefined>
    const ids = axis === 'rows' ? axes.rowIds : axes.colIds
    const map = sheet.mapOf(axis === 'rows' ? 'rowMeta' : 'colMeta')
    const indexes = which === 'all'
      ? new Set([...Object.keys(data).map(Number), ...[...map.keys()].map((id) => (axis === 'rows' ? axes.rowIndex : axes.colIndex).get(id)).filter((index): index is number => index !== undefined)])
      : which
    const defaultSize = axis === 'rows' ? sheet.defaultRowHeight : sheet.defaultColWidth
    for (const index of indexes) {
      const id = ids[index]
      if (id === undefined) continue
      const entry = data[index]
      const previous = map.get(id) ?? null
      const next: RowMeta = {}
      if (entry) {
        const size = axis === 'rows' ? (entry.ia === BooleanNumber.FALSE ? entry.h : undefined) : entry.w
        if (typeof size === 'number' && Math.round(size * 100) / 100 !== defaultSize) next.size = Math.round(size * 100) / 100
        if (entry.hd === BooleanNumber.TRUE) next.hidden = true
        if (entry.s) {
          const style = typeof entry.s === 'string' ? workbook.getStyles().get(entry.s) : entry.s
          const styleId = this.model.internStyle(styleFromUniver(style, this.model.style(previous?.style)))
          if (styleId) next.style = styleId
        }
      }
      if (previous?.level) next.level = previous.level
      if (previous?.collapsed) next.collapsed = true
      if (same(next, previous)) continue
      if (Object.keys(next).length) map.set(id, next)
      else map.delete(id)
    }
  }

  private syncMerges(worksheet: Worksheet, sheet: Sheet): void {
    const axes = this.axes(sheet.id)
    if (!axes) return
    const map = sheet.mapOf('merges')
    const want = new Map<string, { r1: string; c1: string }>()
    for (const range of worksheet.getMergeData()) {
      const key = axes.key(range.startRow, range.startColumn)
      const r1 = axes.rowIds[range.endRow]
      const c1 = axes.colIds[range.endColumn]
      if (key && r1 && c1) want.set(key, { r1, c1 })
    }
    for (const key of [...map.keys()]) if (!want.has(key)) map.delete(key)
    for (const [key, end] of want) if (!same(map.get(key), end)) map.set(key, end)
  }

  /** After structural edits and renames: every formula as Univer rewrote it. */
  private syncFormulas(workbook: UniverWorkbook): void {
    for (const worksheet of workbook.getSheets()) {
      const sheet = this.sheet(worksheet.getSheetId())
      const axes = sheet ? this.axes(sheet.id) : null
      if (!sheet || !axes) continue
      const positions = new Set<string>()
      worksheet.getCellMatrix().forValue((row, col, cell) => {
        if (cell?.f || cell?.si) positions.add(`${row}:${col}`)
      })
      for (const [key, content] of sheet.peekMap('cells')?.entries() ?? []) {
        if (content.f === undefined) continue
        const at = axes.position(key)
        if (at) positions.add(`${at.row}:${at.col}`)
      }
      for (const at of positions) {
        const [row, col] = at.split(':').map(Number) as [number, number]
        this.syncCell(workbook, worksheet, sheet, row, col)
      }
    }
  }

  private univerNames(): DefinedName[] {
    const map = this.definedNames.getDefinedNameMap(this.unitId) ?? {}
    return Object.values(map).map((item) => {
      const name: DefinedName = { name: item.name, ref: item.formulaOrRefString.replace(/^=+/, '') }
      if (item.localSheetId && item.localSheetId !== SCOPE_WORKBOOK_VALUE_DEFINED_NAME) name.scope = item.localSheetId
      if (item.comment) name.comment = item.comment
      if (item.hidden) name.hidden = true
      return name
    })
  }

  private syncNames(): void {
    const names = this.model.namesMap()
    const want = new Map(this.univerNames().map((name) => [definedNameKey(name.name, name.scope), name]))
    for (const key of [...names.keys()]) if (!want.has(key)) names.delete(key)
    for (const [key, name] of want) if (!same(names.get(key), name)) names.set(key, name)
  }

  // Remote: model → Univer -------------------------------------------------------------------

  private remoteSheet(sheetId: string): RemoteSheet {
    this.remote ??= { sheets: new Map(), sheetList: false, names: false, calculation: false, defaultFont: false }
    let entry = this.remote.sheets.get(sheetId)
    if (!entry) this.remote.sheets.set(sheetId, entry = { meta: new Set(), cells: new Set(), rowMeta: new Set(), colMeta: new Set(), merges: false, plugins: new Set(), rowsDelta: null, colsDelta: null })
    return entry
  }

  private collectRemote(events: Array<Y.YEvent<Y.AbstractType<unknown>>>): void {
    this.remote ??= { sheets: new Map(), sheetList: false, names: false, calculation: false, defaultFont: false }
    const remote = this.remote
    for (const event of events) {
      const target = event.target
      const path = event.path
      if (target === this.model.order || target === this.model.sheetMaps) {
        remote.sheetList = true
        continue
      }
      if (event.currentTarget === this.model.root) {
        if (target === this.model.root) {
          if (event.changes.keys.has('calc')) remote.calculation = true
          if (event.changes.keys.has('names')) remote.names = true
          if (event.changes.keys.has('defaultFont')) remote.defaultFont = true
        } else if (path[0] === 'names') {
          remote.names = true
        }
        continue
      }
      // Below the sheets root, paths are [sheetId] or [sheetId, field].
      const sheetId = typeof path[0] === 'string' ? path[0] : null
      if (!sheetId || event.currentTarget !== this.model.sheetMaps || !this.model.sheetMaps.has(sheetId)) continue
      const entry = this.remoteSheet(sheetId)
      if (path.length === 1) {
        for (const key of event.changes.keys.keys()) {
          entry.meta.add(key)
          const plugin = PLUGIN_SYNCS.find((candidate) => candidate.metaKeys?.includes(key))
          if (plugin) entry.plugins.add(plugin.id)
        }
        continue
      }
      const field = path[1]
      if (field === 'rows' || field === 'cols') {
        // One event per array per transaction: its delta, against the array before it.
        const delta = event.changes.delta as RemoteSheet['rowsDelta']
        if (field === 'rows') entry.rowsDelta = delta
        else entry.colsDelta = delta
        continue
      }
      const keys = [...event.changes.keys.keys()]
      switch (field) {
        case 'cells':
        case 'formats':
        case 'links':
          for (const key of keys) entry.cells.add(key)
          break
        case 'rowMeta':
          for (const key of keys) entry.rowMeta.add(key)
          break
        case 'colMeta':
          for (const key of keys) entry.colMeta.add(key)
          break
        case 'merges':
          entry.merges = true
          break
        default: {
          const plugin = PLUGIN_SYNCS.find((candidate) => candidate.fields.includes(field as never))
          if (plugin) entry.plugins.add(plugin.id)
        }
      }
    }
  }

  private applyRemote(remote: NonNullable<SheetBridge['remote']>): void {
    const workbook = this.workbook()
    if (!workbook || this.disposed) return
    // Local marks refer to Univer's pre-remote grid: flush them against the preserved pre-remote
    // `axesCache` without letting `reconcileSize` truncate or expand Yjs against stale Univer dimensions.
    this.flush(true)
    this.applyingRemote++
    try {
      const added = remote.sheetList ? this.applySheetList(workbook) : new Set<string>()
      for (const [sheetId, entry] of remote.sheets) {
        if (added.has(sheetId)) continue
        const worksheet = workbook.getSheetBySheetId(sheetId)
        const sheet = this.sheet(sheetId)
        if (!worksheet || !sheet) continue
        const structural = Boolean(entry.rowsDelta || entry.colsDelta)
        if (structural) {
          this.axesCache.delete(sheetId)
          if (entry.rowsDelta) this.applyAxisDelta(worksheet, 'row', entry.rowsDelta)
          if (entry.colsDelta) this.applyAxisDelta(worksheet, 'column', entry.colsDelta)
          this.reconcileUniverSize(worksheet, sheet)
          this.axesCache.set(sheetId, sheet.axes())
        }
        if (entry.meta.size) this.applyMeta(worksheet, sheet, entry.meta)
        if (entry.cells.size) this.applyCells(sheet, entry.cells)
        if (entry.rowMeta.size || structural) this.applyAxisMeta(workbook, sheet, 'rows', structural ? null : entry.rowMeta)
        if (entry.colMeta.size || structural) this.applyAxisMeta(workbook, sheet, 'cols', structural ? null : entry.colMeta)
        if (entry.merges || structural) this.applyMerges(worksheet, sheet)
        if (worksheet === workbook.getActiveSheet()) {
          if (entry.colMeta.size || structural) this.measureRows()
          else if (entry.cells.size) this.measureRows(entry.cells)
        }
        const plugins = structural ? PLUGIN_SYNCS : PLUGIN_SYNCS.filter((plugin) => entry.plugins.has(plugin.id))
        for (const plugin of plugins) plugin.push(this, sheetId)
      }
      if (remote.names || remote.sheetList) this.applyNames()
      if (remote.calculation) this.exec('sheet.mutation.set-workbook-calculation-settings', { unitId: this.unitId, settings: calculationSettings(this.model) })
      if (remote.defaultFont) this.applyDefaultFont(workbook)
      this.stats.remoteBatches++
    } catch (error) {
      this.fail(error)
    } finally {
      this.applyingRemote--
    }
  }

  /** Adds, removes and reorders Univer's sheets to match the model; returns the sheets added. */
  private applySheetList(workbook: UniverWorkbook): Set<string> {
    const added = new Set<string>()
    const ids = this.model.sheetIds()
    const names = this.model.sheetNames()
    for (const worksheet of workbook.getSheets()) {
      if (ids.includes(worksheet.getSheetId())) continue
      this.axesCache.delete(worksheet.getSheetId())
      this.exec('sheet.mutation.remove-sheet', { unitId: this.unitId, subUnitId: worksheet.getSheetId(), subUnitName: worksheet.getName() })
    }
    ids.forEach((id, index) => {
      if (workbook.getSheetBySheetId(id)) return
      const sheet = this.sheet(id)
      if (!sheet) return
      const styles: Record<string, IStyleData | null> = {}
      const data = sheetToUniver(sheet, styles)
      data.name = names.get(id) ?? data.name
      this.exec('sheet.mutation.insert-sheet', {
        unitId: this.unitId,
        index: Math.min(index, workbook.getSheets().length),
        sheet: mergeWorksheetSnapshotWithDefault(data),
        styles: Object.fromEntries(Object.entries(styles).filter(([, style]) => style)),
      })
      added.add(id)
      this.axesCache.set(id, sheet.axes())
      for (const plugin of PLUGIN_SYNCS) plugin.push(this, id)
    })
    ids.forEach((id, toOrder) => {
      const fromOrder = workbook.getSheetOrders().indexOf(id)
      if (fromOrder !== -1 && fromOrder !== toOrder) this.exec('sheet.mutation.set-worksheet-order', { unitId: this.unitId, subUnitId: id, fromOrder, toOrder })
    })
    // Names can change when a duplicate is resolved on read.
    for (const worksheet of workbook.getSheets()) {
      const name = names.get(worksheet.getSheetId())
      if (name && name !== worksheet.getName()) this.exec('sheet.mutation.set-worksheet-name', { unitId: this.unitId, subUnitId: worksheet.getSheetId(), name })
    }
    return added
  }

  private applyAxisDelta(worksheet: Worksheet, axis: 'row' | 'column', delta: NonNullable<RemoteSheet['rowsDelta']>): void {
    const base = { unitId: this.unitId, subUnitId: worksheet.getSheetId() }
    let at = 0
    for (const op of delta) {
      if (op.retain) {
        at += op.retain
      } else if (op.delete) {
        const end = at + op.delete - 1
        if (axis === 'row') {
          this.exec('sheet.mutation.remove-rows', { ...base, range: { startRow: at, endRow: end, startColumn: 0, endColumn: worksheet.getMaxColumns() - 1 } })
        } else {
          this.exec('sheet.mutation.remove-col', { ...base, range: { startRow: 0, endRow: worksheet.getMaxRows() - 1, startColumn: at, endColumn: end } })
        }
      } else if (op.insert) {
        const count = op.insert.length
        if (axis === 'row') {
          this.exec('sheet.mutation.insert-row', { ...base, range: { startRow: at, endRow: at + count - 1, startColumn: 0, endColumn: worksheet.getMaxColumns() - 1 } })
        } else {
          this.exec('sheet.mutation.insert-col', { ...base, range: { startRow: 0, endRow: worksheet.getMaxRows() - 1, startColumn: at, endColumn: at + count - 1 } })
        }
        at += count
      }
    }
  }

  /** If deltas couldn't be followed (e.g. two events), at least the grid size matches. */
  private reconcileUniverSize(worksheet: Worksheet, sheet: Sheet): void {
    const base = { unitId: this.unitId, subUnitId: sheet.id }
    if (worksheet.getMaxRows() !== sheet.rowCount) this.exec('sheet.mutation.set-worksheet-row-count', { ...base, rowCount: sheet.rowCount })
    if (worksheet.getMaxColumns() !== sheet.colCount) this.exec('sheet.mutation.set-worksheet-column-count', { ...base, columnCount: sheet.colCount })
  }

  private applyMeta(worksheet: Worksheet, sheet: Sheet, keys: Set<string>): void {
    const base = { unitId: this.unitId, subUnitId: sheet.id }
    if (keys.has(SHEET_FIELDS.name) && sheet.name !== worksheet.getName()) this.exec('sheet.mutation.set-worksheet-name', { ...base, name: sheet.name })
    if (keys.has(SHEET_FIELDS.tabColor)) this.exec('sheet.mutation.set-tab-color', { ...base, color: sheet.tabColor ?? '' })
    if (keys.has(SHEET_FIELDS.state)) this.exec('sheet.mutation.set-worksheet-hidden', { ...base, hidden: hiddenState(sheet.state) })
    if (keys.has(SHEET_FIELDS.frozenRows) || keys.has(SHEET_FIELDS.frozenCols)) {
      this.exec('sheet.mutation.set-frozen', { ...base, ...freezeToUniver(sheet.frozen.rows, sheet.frozen.cols) })
    }
    if (keys.has(SHEET_FIELDS.showGridlines)) this.exec('sheet.mutation.toggle-gridlines', { ...base, showGridlines: sheet.showGridlines ? BooleanNumber.TRUE : BooleanNumber.FALSE })
    if (keys.has(SHEET_FIELDS.defaultRowHeight) || keys.has(SHEET_FIELDS.defaultColWidth)) {
      // No mutation sets these; they are read when Univer lays the sheet out.
      const config = worksheet.getConfig()
      config.defaultRowHeight = sheet.defaultRowHeight
      config.defaultColumnWidth = sheet.defaultColWidth
    }
  }

  /** The Univer cell (value, link, style) for a model cell. */
  cellData(sheet: Sheet, key: string): ICellData | null {
    const content = sheet.getCellByKey(key)
    const link = sheet.peekMap('links')?.get(key) ?? null
    const style = this.model.style(sheet.peekMap('formats')?.get(key))
    if (!content && !link && !style) return null
    return { ...contentToUniver(content, gridLink(sheet, link)), s: style ? styleToUniver(style) : null } as ICellData
  }

  /**
   * Automatic heights are local measurements, absent from Yjs. Univer schedules them
   * for user commands but not when mounting a snapshot or applying remote mutations.
   * Its idle queue batches rows and respects manually sized rows.
   */
  measureRows(changed?: Set<string>): void {
    if (this.disposed) return
    const worksheet = this.workbook()?.getActiveSheet()
    const sheet = worksheet && this.sheet(worksheet.getSheetId())
    if (!worksheet || !sheet) return
    const axes = this.axes(sheet.id)
    if (!axes) return
    const formats = sheet.peekMap('formats')
    const { rowData } = worksheet.getConfig()
    const rows = new Set<number>()
    for (const key of changed ?? formats?.keys() ?? []) {
      const at = axes.position(key)
      if (!at || rows.has(at.row)) continue
      const style = this.model.style(formats?.get(key))
      if (style?.alignment?.wrap || style?.alignment?.rotation || style?.font?.size || rowData[at.row]?.ah) rows.add(at.row)
    }
    if (!rows.size) return
    const ranges = [...rows].map((row) => ({ startRow: row, endRow: row, startColumn: 0, endColumn: 0 }))
    this.exec(MarkDirtyRowAutoHeightOperation.id, { unitId: this.unitId, subUnitId: sheet.id, id: `${this.hostId}-${++this.measurementId}`, ranges })
  }

  private applyCells(sheet: Sheet, keys: Set<string>): void {
    const axes = this.axes(sheet.id)
    if (!axes) return
    const cellValue: Record<number, Record<number, ICellData | null>> = {}
    let count = 0
    for (const key of keys) {
      const at = axes.position(key)
      if (!at) continue
      ;(cellValue[at.row] ??= {})[at.col] = this.cellData(sheet, key)
      count++
    }
    if (count) this.exec('sheet.mutation.set-range-values', { unitId: this.unitId, subUnitId: sheet.id, cellValue, isOverrideStyle: true })
  }

  private applyAxisMeta(workbook: UniverWorkbook, sheet: Sheet, axis: 'rows' | 'cols', ids: Set<string> | null): void {
    const axes = this.axes(sheet.id)
    const worksheet = workbook.getSheetBySheetId(sheet.id)
    if (!axes || !worksheet) return
    const base = { unitId: this.unitId, subUnitId: sheet.id }
    const map = sheet.peekMap(axis === 'rows' ? 'rowMeta' : 'colMeta')
    const index = axis === 'rows' ? axes.rowIndex : axes.colIndex
    const config = worksheet.getConfig()
    const current = (axis === 'rows' ? config.rowData : config.columnData) as Record<number, { h?: number; w?: number; hd?: number; s?: unknown; ia?: number } | undefined>
    // Which indexes to look at: the changed ids, or (after structural changes) everything either side has.
    const indexes = new Set<number>()
    if (ids) {
      for (const id of ids) {
        const at = index.get(id)
        if (at !== undefined) indexes.add(at)
      }
    } else {
      for (const id of map?.keys() ?? []) {
        const at = index.get(id)
        if (at !== undefined) indexes.add(at)
      }
      for (const at of Object.keys(current)) indexes.add(Number(at))
    }
    const sizes: Record<number, number> = {}
    const hide: IRange[] = []
    const show: IRange[] = []
    const styleData: Record<number, { s: IStyleData | null }> = {}
    const defaultSize = axis === 'rows' ? sheet.defaultRowHeight : sheet.defaultColWidth
    const rangeAt = (at: number): IRange => axis === 'rows'
      ? { startRow: at, endRow: at, startColumn: 0, endColumn: Math.max(0, worksheet.getMaxColumns() - 1) }
      : { startRow: 0, endRow: Math.max(0, worksheet.getMaxRows() - 1), startColumn: at, endColumn: at }
    for (const at of indexes) {
      const id = (axis === 'rows' ? axes.rowIds : axes.colIds)[at]
      if (id === undefined) continue
      const meta = map?.get(id)
      const have = current[at]
      const size = meta?.size ?? defaultSize
      const haveSize = axis === 'rows' ? (have?.ia === BooleanNumber.FALSE ? have.h : undefined) ?? defaultSize : have?.w ?? defaultSize
      if (size !== haveSize) sizes[at] = size
      if (Boolean(meta?.hidden) !== (have?.hd === BooleanNumber.TRUE)) (meta?.hidden ? hide : show).push(rangeAt(at))
      const style = this.model.style(meta?.style)
      const haveStyle = have?.s ? (typeof have.s === 'string' ? workbook.getStyles().get(have.s) : have.s as IStyleData) : null
      if (!same(style ? styleToUniver(style) : null, haveStyle && Object.keys(haveStyle).length ? haveStyle : null)) styleData[at] = { s: style ? styleToUniver(style) : null }
    }
    const sizeIndexes = Object.keys(sizes).map(Number)
    if (sizeIndexes.length) {
      const ranges = sizeIndexes.map(rangeAt)
      if (axis === 'rows') {
        this.exec('sheet.mutation.set-worksheet-row-is-auto-height', { ...base, ranges, autoHeightInfo: BooleanNumber.FALSE })
        this.exec('sheet.mutation.set-worksheet-row-height', { ...base, ranges, rowHeight: sizes })
      } else {
        this.exec('sheet.mutation.set-worksheet-col-width', { ...base, ranges, colWidth: sizes })
      }
    }
    if (hide.length) this.exec(axis === 'rows' ? 'sheet.mutation.set-row-hidden' : 'sheet.mutation.set-col-hidden', { ...base, ranges: hide })
    if (show.length) this.exec(axis === 'rows' ? 'sheet.mutation.set-row-visible' : 'sheet.mutation.set-col-visible', { ...base, ranges: show })
    if (Object.keys(styleData).length) {
      if (axis === 'rows') this.exec('sheet.mutation.set-row-data', { ...base, rowData: styleData })
      else this.exec('sheet.mutation.set-col-data', { ...base, columnData: styleData })
    }
  }

  private applyMerges(worksheet: Worksheet, sheet: Sheet): void {
    const axes = this.axes(sheet.id)
    if (!axes) return
    const key = (range: IRange) => `${range.startRow}:${range.startColumn}:${range.endRow}:${range.endColumn}`
    const want = sheet.merges(axes)
    const wantKeys = new Set(want.map(key))
    const have = worksheet.getMergeData()
    const haveKeys = new Set(have.map(key))
    const base = { unitId: this.unitId, subUnitId: sheet.id }
    const remove = have.filter((range) => !wantKeys.has(key(range)))
    const add = want.filter((range) => !haveKeys.has(key(range)))
    if (remove.length) this.exec('sheet.mutation.remove-worksheet-merge', { ...base, ranges: remove })
    if (add.length) this.exec('sheet.mutation.add-worksheet-merge', { ...base, ranges: add })
  }

  private applyNames(): void {
    const want = new Map(this.model.definedNames().map((name) => [definedNameKey(name.name, name.scope), name]))
    const map = this.definedNames.getDefinedNameMap(this.unitId) ?? {}
    const have = new Map(Object.values(map).map((item) => [definedNameKey(item.name, item.localSheetId && item.localSheetId !== SCOPE_WORKBOOK_VALUE_DEFINED_NAME ? item.localSheetId : undefined), item]))
    for (const [key, item] of have) {
      if (!want.has(key)) this.exec('formula.mutation.remove-defined-name', { unitId: this.unitId, id: item.id, name: item.name })
    }
    for (const [key, name] of want) {
      const item = have.get(key)
      const formulaOrRefString = `=${name.ref}`
      if (item && item.formulaOrRefString === formulaOrRefString && (item.comment ?? '') === (name.comment ?? '') && Boolean(item.hidden) === Boolean(name.hidden)) continue
      this.exec('formula.mutation.set-defined-name', {
        unitId: this.unitId,
        id: item?.id ?? key,
        name: name.name,
        formulaOrRefString,
        comment: name.comment ?? '',
        localSheetId: name.scope ?? SCOPE_WORKBOOK_VALUE_DEFINED_NAME,
        hidden: Boolean(name.hidden),
      })
    }
  }

  private applyDefaultFont(workbook: UniverWorkbook): void {
    const font = this.model.defaultFont()
    for (const worksheet of workbook.getSheets()) {
      this.exec('sheet.mutation.set-worksheet-default-style', { unitId: this.unitId, subUnitId: worksheet.getSheetId(), defaultStyle: { ff: font.name, fs: font.size } })
    }
  }

  /** Applies everything the model holds outside the grid snapshot (after mounting). */
  pushAll(): void {
    this.applyingRemote++
    try {
      for (const sheet of this.model.sheets()) for (const plugin of PLUGIN_SYNCS) plugin.push(this, sheet.id)
      this.applyNames()
    } catch (error) {
      this.fail(error)
    } finally {
      this.applyingRemote--
    }
  }

  // Comparisons for tests and the error boundary ----------------------------------------------

  /**
   * Differences between what Univer shows and what the model holds, per cell (values, formulas,
   * styles, links), merges, and sizes; empty when they agree.
   */
  divergence(limit = 20): string[] {
    const out: string[] = []
    const workbook = this.workbook()
    if (!workbook) return ['no workbook']
    const ids = this.model.sheetIds()
    const order = workbook.getSheetOrders()
    if (!same(ids, order)) out.push(`sheet order: model ${ids.join(',')} vs univer ${order.join(',')}`)
    for (const sheet of this.model.sheets()) {
      const worksheet = workbook.getSheetBySheetId(sheet.id)
      if (!worksheet) continue
      const axes = sheet.axes()
      if (worksheet.getMaxRows() !== axes.rowCount || worksheet.getMaxColumns() !== axes.colCount) {
        out.push(`${sheet.name}: size model ${axes.rowCount}x${axes.colCount} vs univer ${worksheet.getMaxRows()}x${worksheet.getMaxColumns()}`)
      }
      if (worksheet.getName() !== sheet.name) out.push(`${sheet.id}: name model ${sheet.name} vs univer ${worksheet.getName()}`)
      const positions = new Set<string>()
      worksheet.getCellMatrix().forValue((row, col) => { positions.add(`${row}:${col}`) })
      for (const field of ['cells', 'formats', 'links'] as const) {
        for (const key of sheet.peekMap(field)?.keys() ?? []) {
          const at = axes.position(key)
          if (at) positions.add(`${at.row}:${at.col}`)
        }
      }
      for (const at of positions) {
        if (out.length >= limit) return out
        const [row, col] = at.split(':').map(Number) as [number, number]
        const key = axes.key(row, col)
        if (!key) continue
        const { raw, formula, style } = this.readCell(workbook, worksheet, row, col)
        const previous = sheet.getCellByKey(key)
        const read = contentFromUniver(raw, formula, previous, this.model.defaultFont())
        if (!same(normalizeContent(read.content), previous)) out.push(`${sheet.name}!${row}:${col} content model ${stableStringify(previous)} vs univer ${stableStringify(read.content)}`)
        const modelStyle: CellStyle | null = this.model.style(sheet.peekMap('formats')?.get(key))
        if (!same(styleFromUniver(style as Nullable<IStyleData>, modelStyle), modelStyle)) out.push(`${sheet.name}!${row}:${col} style model ${stableStringify(modelStyle)} vs univer ${stableStringify(style)}`)
      }
      const merges = sheet.merges(axes).map((range) => `${range.startRow}:${range.startColumn}:${range.endRow}:${range.endColumn}`).sort()
      const univerMerges = worksheet.getMergeData().map((range) => `${range.startRow}:${range.startColumn}:${range.endRow}:${range.endColumn}`).sort()
      if (!same(merges, univerMerges)) out.push(`${sheet.name}: merges model ${merges} vs univer ${univerMerges}`)
      for (const plugin of PLUGIN_SYNCS) {
        const diff = plugin.diff?.(this, sheet.id)
        if (diff) out.push(`${sheet.name}: ${plugin.id} ${diff}`)
      }
    }
    return out.slice(0, limit)
  }

  /** A failed asset request or rejected command need not rebuild the entire grid. */
  notice(message: string): void {
    if (!this.disposed) this.options.onNotice?.(message)
  }

  /** Reports a failure that needs a new grid built from Yjs. */
  reportError(error: unknown): void {
    this.fail(error)
  }

  /** Marks a plugin's Univer state as changed locally and schedules a flush. */
  requestPull(sheetId: string, pluginId: string): void {
    if (this.disposed || this.options.readOnly) return
    this.sheetDirty(sheetId).plugins.add(pluginId)
    this.scheduleFlush()
  }

  /** Pushes a plugin's model state to Univer again (after async work, e.g. an image loaded). */
  repush(sheetId: string, pluginId: string): void {
    if (this.disposed) return
    try {
      this.pluginById(pluginId)?.push(this, sheetId)
    } catch (error) {
      this.fail(error)
    }
  }

  private fail(error: unknown): void {
    if (this.disposed) return
    this.stats.errors.push(error instanceof Error ? `${error.message}\n${error.stack ?? ''}` : String(error))
    if (import.meta.env?.DEV) console.error('[spreadsheet bridge]', error)
    this.options.onError?.(error)
  }
}

import { CellValueType } from '@univerjs/core'
import { createRoot } from 'react-dom/client'
import { SPREADSHEET_LAYOUT, workbookToDelimited } from '@pulpo/office/spreadsheet'
import SheetSurface from '../../web/src/features/office/spreadsheet/univer/SheetSurface'
import type { SheetController } from '../../web/src/features/office/spreadsheet/univer/controller'
import { root, runPage } from './runtime'
import './spreadsheet.css'

const actions: Record<string, string> = {
  bold: 'set-range-bold', italic: 'set-range-italic', strike: 'set-range-stroke',
  currency: 'numfmt.set.currency', percent: 'numfmt.set.percent',
  decimals: 'numfmt.add.decimal.command', fewerDecimals: 'numfmt.subtract.decimal.command',
  filter: 'smart-toggle-filter',
}

runPage('spreadsheet', SPREADSHEET_LAYOUT.schemaVersion, (replica) => {
  const { init, doc, awareness } = replica
  const react = createRoot(root)
  let controller: SheetController | null = null
  let subscription: { dispose(): void } | undefined
  let frame = 0
  // Search populated cells only. Recheck each value before replacing so a
  // remote edit cannot be overwritten while the native sheet is open.
  let matches: { row: number; col: number; text: string; sheetId: string }[] = []
  let match = -1
  let search = ''
  function nextMatch() {
    if (!matches.length) return
    match = (match + 1) % matches.length
    const { row, col, sheetId } = matches[match]!
    const sheet = controller?.api.getActiveWorkbook()?.getSheetBySheetId(sheetId)
    sheet?.getRange(row, col).activate()
    sheet?.scrollToCell(row, col)
    report()
  }
  function find(value: string) {
    search = value
    matches = []
    match = -1
    const sheet = controller?.api.getActiveWorkbook()?.getActiveSheet()
    if (value && sheet) {
      const sheetId = sheet.getSheetId()
      const needle = value.toLowerCase()
      sheet.getSheet().getCellMatrix().forValue((row, col, cell) => {
        const text = String(cell?.v ?? '')
        if (text.toLowerCase().includes(needle)) matches.push({ row, col, sheetId, text })
      })
      nextMatch()
    }
    report()
  }
  function report() {
    if (frame) return
    frame = requestAnimationFrame(() => {
      frame = 0
      const book = controller?.api.getActiveWorkbook()
      if (!book || !controller) return
      const state = controller.getState()
      const sheet = book.getActiveSheet()
      const { row, col, address, zoom, editing } = state
      const cell = sheet.getRange(row, col)
      const raw = cell.getFormula() || String(cell.getValue() ?? '')
      const active = (['bold', 'italic', 'strike'] as const).filter((key) => state[key]) as string[]
      if (state.merged) active.push('merge')
      if (state.hAlign) active.push(state.hAlign)
      const sheets = book.getSheets().map((item) => ({
        id: item.getSheetId(), name: item.getSheetName(), hidden: item.isSheetHidden(), color: item.getTabColor(),
      }))
      replica.state({
        kind: 'spreadsheet', matches: matches.length, editable: init.editable, sheets, sheetId: sheet.getSheetId(), row, col, address, raw, zoom,
        active, disabled: [...(state.canUndo ? [] : ['undo']), ...(state.canRedo ? [] : ['redo'])],
      }, editing)
    })
  }
  const urls = new Map<string, string>()
  const assets = {
    url: (sha: string) => urls.get(sha) ?? null,
    async load(sha: string) { const url = await replica.asset(sha); urls.set(sha, url); return url },
    lookup(url: string) {
      for (const [sha256, src] of urls) if (src === url) return { sha256, mimeType: src.slice(5, src.indexOf(';')) }
      return null
    },
    async upload(): Promise<never> { throw new Error('Use the web app to add spreadsheet pictures.') },
  }
  function render() {
    react.render(<SheetSurface
      doc={doc} awareness={awareness} user={{ id: String(doc.clientID), name: init.user.name }}
      locale={init.locale.startsWith('es') ? 'es-ES' : 'en-US'} readOnly={!init.editable}
      assets={assets} onEditChart={() => replica.notice('Edit this chart on the web.')}
      onController={(next) => {
        subscription?.dispose()
        controller = next
        subscription = next?.onCommand(report)
        report()
      }}
      onFatal={(error) => replica.post({ type: 'error', session: init.session, message: String(error) })}
      onNotice={replica.notice}
    />)
  }
  render()
  // The desktop grid treats touch drags as range selection. Translate a quick
  // drag to wheel deltas. Holding first preserves Univer's selection gesture.
  let drag: { x: number; y: number; time: number; scrolling: boolean } | undefined
  function pointer(event: PointerEvent) {
    if (event.pointerType !== 'touch') return
    if (event.type === 'pointerdown') {
      drag = event.isPrimary && event.target instanceof HTMLCanvasElement
        ? { x: event.clientX, y: event.clientY, time: event.timeStamp, scrolling: false } : undefined
      return
    }
    if (!drag || !event.isPrimary) return
    if (event.type !== 'pointermove') { drag = undefined; return }
    if (!drag.scrolling && event.timeStamp - drag.time > 350) return
    const deltaX = drag.x - event.clientX
    const deltaY = drag.y - event.clientY
    if (!drag.scrolling && Math.hypot(deltaX, deltaY) < 6) return
    drag.scrolling = true
    drag.x = event.clientX
    drag.y = event.clientY
    event.stopImmediatePropagation()
    event.preventDefault()
    event.target?.dispatchEvent(new WheelEvent('wheel', {
      bubbles: true, cancelable: true, clientX: event.clientX, clientY: event.clientY,
      deltaX, deltaY, deltaMode: WheelEvent.DOM_DELTA_PIXEL,
    }))
  }
  const pointerEvents = ['pointerdown', 'pointermove', 'pointerup', 'pointercancel'] as const
  for (const name of pointerEvents) window.addEventListener(name, pointer, true)
  let pinch = 0
  function distance(touches: TouchList) {
    return Math.hypot(touches[0]!.clientX - touches[1]!.clientX, touches[0]!.clientY - touches[1]!.clientY)
  }
  function zoom(event: TouchEvent) {
    if (event.touches.length !== 2 || !controller) { pinch = 0; return }
    event.preventDefault()
    const d = distance(event.touches)
    if (!pinch) pinch = d / controller.getState().zoom
    else controller.setZoom(Math.max(0.3, d / pinch))
  }
  root.addEventListener('touchstart', zoom, { passive: false })
  root.addEventListener('touchmove', zoom, { passive: false })
  root.addEventListener('touchend', zoom)
  return {
    flush() { controller?.bridge.flush() },
    destroy() {
      for (const name of pointerEvents) window.removeEventListener(name, pointer, true)
      root.removeEventListener('touchstart', zoom)
      root.removeEventListener('touchmove', zoom)
      root.removeEventListener('touchend', zoom)
      react.unmount()
      cancelAnimationFrame(frame)
    },
    receive(event) {
      if (event.type === 'editable') return render()
      if (event.type === 'export') {
        controller?.bridge.flush()
        replica.post({ type: 'export', requestId: event.requestId, session: init.session, data: workbookToDelimited(doc, { sheet: controller?.getState().sheetName ?? undefined }) })
        return
      }
      const book = controller?.api.getActiveWorkbook()
      if (!controller || !book || event.type !== 'command') return
      const { command, args } = event
      const sheet = args?.id ? book.getSheetBySheetId(args.id) : book.getActiveSheet()
      if (!sheet) return
      if (command === 'sheet') { book.setActiveSheet(sheet); report(); return }
      if (command === 'zoom') { controller.setZoom(Number(args?.value)); return }
      const value = args?.value ?? ''
      if (command === 'goTo') {
        if (!/^[A-Z]{1,3}[1-9]\d{0,6}$/i.test(value)) return replica.notice('Enter a cell such as B12.')
        const range = sheet.getRange(value.toUpperCase())
        if (range.getRow() >= sheet.getMaxRows() || range.getColumn() >= sheet.getMaxColumns()) return replica.notice('Cell outside this sheet.')
        range.activate()
        sheet.scrollToCell(range.getRow(), range.getColumn())
        report()
        return
      }
      if (command === 'find' || command === 'clearFind') return find(value)
      if (command === 'next') return nextMatch()
      if (!init.editable) return
      const state = controller.getState()
      switch (command) {
        case 'replace': case 'replaceAll': {
          if (!search || !matches.length) break
          const pattern = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi')
          const values: Record<number, Record<number, { v: string | null; t: number }>> = {}
          let skipped = 0
          for (const { row, col, text, sheetId } of command === 'replace' ? [matches[match]!] : matches) {
            const cell = sheet.getSheet().getCellRaw(row, col)
            if (sheetId !== sheet.getSheetId() || cell?.f || cell?.p || String(cell?.v ?? '') !== text) { skipped++; continue }
            const v = text.replace(pattern, () => value)
            values[row] ??= {}
            values[row]![col] = { v: v || null, t: CellValueType.STRING }
          }
          if (skipped) replica.notice('Skipped formulas, rich text or changed cells.')
          if (Object.keys(values).length) void controller.run('sheet.command.set-range-values', {
            unitId: book.getId(), subUnitId: sheet.getSheetId(), value: values,
          }).then(() => find(search))
          break
        }
        case 'sortAsc': case 'sortDesc': sheet.sort(state.col, command === 'sortAsc'); break
        case 'fontSize': void controller.run('sheet.command.set-range-fontsize', { value: Number(value) }); break
        case 'fontFamily': void controller.run('sheet.command.set-range-font-family', { value }); break
        case 'numberFormat': controller.setNumberFormat(value || null); break
        case 'duplicateSheet': book.setActiveSheet(book.duplicateSheet(sheet)); break
        case 'deleteSheet': case 'hideSheet': {
          if (book.getSheets().filter((item) => !item.isSheetHidden()).length <= 1) return replica.notice('Keep at least one sheet visible.')
          if (command === 'deleteSheet') book.deleteSheet(sheet)
          else sheet.hideSheet()
          break
        }
        case 'showSheet': sheet.showSheet(); break
        case 'moveLeft': case 'moveRight': {
          const index = book.getSheets().findIndex((item) => item.getSheetId() === sheet.getSheetId())
          const next = index + (command === 'moveLeft' ? -1 : 1)
          if (next >= 0 && next < book.getSheets().length) book.moveSheet(sheet, next)
          break
        }
        case 'undo': controller.undo(); break
        case 'redo': controller.redo(); break
        case 'cell': {
          const range = sheet.getRange(args?.row ?? state.row, args?.col ?? state.col)
          if (value === '') range.clearContent()
          else if (value.startsWith('=')) range.setFormula(value)
          else range.setValue(/^-?(0|[1-9]\d*)(\.\d+)?$/.test(value) ? Number(value) : value)
          break
        }
        case 'addSheet': book.setActiveSheet(book.insertSheet()); break
        case 'renameSheet': sheet.setName(value); break
        case 'tabColor': sheet.setTabColor(value); break
        case 'left': case 'center': case 'right': controller.setHAlign(command); break
        case 'fill': case 'color': void controller.run(command === 'fill' ? 'sheet.command.set-background-color' : 'sheet.command.set-range-text-color', { value }); break
        case 'borders': controller.setBorders(value || 'all'); break
        case 'merge': void controller.run(state.merged ? 'sheet.command.remove-worksheet-merge' : 'sheet.command.add-worksheet-merge-all'); break
        case 'freeze': controller.setFrozen(state.frozenRows ? 0 : 1, 0); break
        case 'wrap': controller.setWrap(state.wrap === 'wrap' ? 'overflow' : 'wrap'); break
        default: if (Object.hasOwn(actions, command)) void controller.run('sheet.command.' + actions[command])
      }
      report()
    },
  }
})

// From apps/web, run node tests/spreadsheet-editor.browser.mjs
// Add --production to exercise the built chunks under the desktop renderer CSP.
// Install the browser once with: npx playwright install chromium
//
// The spreadsheet editor (Univer bridged to the Yjs workbook model) in Chromium: typing, formulas,
// formatting from Pulpo's toolbar, structure edits, undo, plugin state (conditional formats, data
// validation, filter, notes, comments), charts, presence, and two pages editing one Y.Doc,
// including a concurrent row insert and edit.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { build, createServer, preview } from 'vite'
import * as Y from 'yjs'
import { createWorkbook } from '@pulpo/office/spreadsheet'
import { importXlsx, writeXlsx } from '@pulpo/office/spreadsheet/xlsx'

const root = new URL('..', import.meta.url).pathname
const port = Number(process.env.PULPO_SPREADSHEET_TEST_PORT ?? 0)
const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
let server
let browser
let outDir
try {
  if (process.argv.includes('--production')) {
    outDir = await mkdtemp(`${root}node_modules/.sheet-test-`)
    const security = await readFile(new URL('../../desktop/src/security.ts', import.meta.url), 'utf8')
    const csp = /export const RENDERER_CSP = "([^"]+)"/.exec(security)?.[1]
    assert.ok(csp?.includes("script-src 'self';"))
    const input = { fixture: `${root}tests/spreadsheet-editor/index.html`, upload: `${root}tests/spreadsheet-editor/preview.html` }
    const { output } = await build({ root, logLevel: 'error', build: { outDir, rolldownOptions: { input } } })
    const chunks = new Map(output.filter((item) => item.type === 'chunk').map((chunk) => [chunk.fileName, chunk]))
    const visited = new Set()
    const checkLazy = (chunk) => {
      if (!chunk || visited.has(chunk)) return
      visited.add(chunk)
      assert.ok(!Object.keys(chunk.modules).some((id) => /node_modules\/(?:@univerjs|echarts|zrender)\//.test(id)), `eager spreadsheet engine in ${chunk.fileName}`)
      for (const id of chunk.imports) checkLazy(chunks.get(id))
    }
    const main = output.find((chunk) => chunk.type === 'chunk' && chunk.name === 'main')
    assert.ok(main)
    checkLazy(main)
    server = await preview({
      root, logLevel: 'error', build: { outDir },
      preview: { host: '127.0.0.1', port, strictPort: true, headers: { 'Content-Security-Policy': csp } },
    })
  } else {
    server = await createServer({
      root,
      logLevel: 'error',
      server: { host: '127.0.0.1', port, strictPort: true },
      // Univer is a lazy chunk: optimize its dependencies up front, not on first load.
      optimizeDeps: {
        entries: [
          'tests/spreadsheet-editor/fixture.tsx',
          'tests/spreadsheet-editor/preview.tsx',
          'src/features/office/spreadsheet/univer/SheetSurface.tsx',
          'src/features/office/spreadsheet/preview/preview.worker.ts',
        ],
      },
    })
    await server.listen()
  }
  const origin = server.resolvedUrls.local[0]
  browser = await chromium.launch()
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })

  const consoleErrors = []
  const open = async (query, target = context) => {
    const page = await target.newPage()
    const errors = []
    page.on('pageerror', (error) => { errors.push(error.message); console.error(error) })
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(message.text().slice(0, 300))
    })
    const response = await page.goto(`${origin}tests/spreadsheet-editor/index.html?${query}`)
    if (outDir) assert.match(response.headers()['content-security-policy'] ?? '', /script-src 'self';/)
    await page.waitForFunction(() => window.__sheet?.ready && window.__sheet.cellBox(0, 0), null, { timeout: 30_000 })
    return { page, errors }
  }

  /** The model's cell at (row, col) of the first sheet. */
  const cell = (page, row, col, sheet = 0) => page.evaluate(([r, c, s]) => window.__sheet.model.sheets()[s].getCell(r, c), [row, col, sheet])
  const styleAt = (page, row, col) => page.evaluate(([r, c]) => window.__sheet.model.sheets()[0].styleAt(r, c), [row, col])
  const divergence = (page) => page.evaluate(() => window.__sheet.controller.bridge.divergence())
  const errorsOf = (page) => page.evaluate(() => window.__sheet.controller.bridge.stats.errors)
  const settle = async (...pages) => {
    for (const page of pages) await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 50))))
  }
  const clickCell = async (page, row, col, options = {}) => {
    const box = await page.evaluate(([r, c]) => window.__sheet.cellBox(r, c), [row, col])
    assert.ok(box, `cell ${row},${col} is on screen`)
    await page.mouse.click(box.x, box.y, options)
  }
  const typeIn = async (page, row, col, text) => {
    await clickCell(page, row, col)
    await page.keyboard.type(text)
    await page.keyboard.press('Enter')
    await settle(page)
  }
  const until = async (page, fn, arg, message) => {
    try {
      await page.waitForFunction(fn, arg, { timeout: 10_000 })
    } catch {
      assert.fail(message)
    }
  }

  const room = `r${Date.now()}`
  const a = await open(`seed&room=${room}&peer=a`)

  // Every mutation Univer registers is synced or deliberately ignored.
  assert.deepEqual(await a.page.evaluate(() => window.__sheet.unclassified()), [], 'no unclassified Univer mutations')

  // Typing values and formulas into the grid writes the model.
  await typeIn(a.page, 0, 0, '5')
  await typeIn(a.page, 1, 0, '7')
  await typeIn(a.page, 2, 0, '=A1+A2')
  await typeIn(a.page, 0, 1, 'Fruit')
  assert.deepEqual(await cell(a.page, 0, 0), { v: 5 })
  assert.deepEqual(await cell(a.page, 1, 0), { v: 7 })
  assert.deepEqual(await cell(a.page, 2, 0), { f: 'A1+A2' })
  assert.deepEqual(await cell(a.page, 0, 1), { v: 'Fruit' })
  assert.equal(await a.page.evaluate(() => window.__sheet.controller.bridge.worksheet(window.__sheet.model.sheetIds()[0]).getCell(2, 0).v), 12, 'the formula computes')

  // Formatting from Pulpo's toolbar.
  await clickCell(a.page, 0, 0)
  await a.page.getByRole('button', { name: 'Bold', exact: true }).click()
  await settle(a.page)
  assert.equal((await styleAt(a.page, 0, 0))?.font?.bold, true, 'bold from the toolbar reaches the model')
  assert.equal(await a.page.getByRole('button', { name: 'Bold', exact: true }).getAttribute('aria-pressed'), 'true', 'the toolbar shows the state under the selection')
  await a.page.getByRole('button', { name: 'Format as percent' }).click()
  await settle(a.page)
  assert.match((await styleAt(a.page, 0, 0))?.numFmt ?? '', /%/, 'percent format')

  // Undo (the bridge's Y.UndoManager) reverts one step at a time, from the keyboard too.
  await clickCell(a.page, 0, 0)
  await a.page.keyboard.press(`${mod}+z`)
  await settle(a.page)
  assert.equal((await styleAt(a.page, 0, 0))?.numFmt ?? null, null, 'undo removes the percent format')
  assert.equal((await styleAt(a.page, 0, 0))?.font?.bold, true, 'but keeps the earlier bold')
  await a.page.getByRole('button', { name: 'Redo' }).click()
  await settle(a.page)
  assert.match((await styleAt(a.page, 0, 0))?.numFmt ?? '', /%/, 'redo restores it')

  // Structure: insert a row above row 2 from the Insert menu.
  await clickCell(a.page, 1, 0)
  await a.page.getByRole('menuitem', { name: 'Insert' }).click()
  await a.page.getByRole('menuitem', { name: 'Row above' }).click()
  await settle(a.page)
  assert.equal(await cell(a.page, 1, 0), null, 'the new row is empty')
  assert.deepEqual(await cell(a.page, 2, 0), { v: 7 })
  assert.deepEqual(await cell(a.page, 3, 0), { f: 'A1+A3' }, 'formulas follow the insert')

  assert.deepEqual(await divergence(a.page), [], 'Univer and the model agree')
  assert.deepEqual(await errorsOf(a.page), [])

  // A second page joins and sees everything.
  const b = await open(`room=${room}&peer=b`)
  await settle(a.page, b.page)
  assert.deepEqual(await cell(b.page, 2, 0), { v: 7 })
  assert.deepEqual(await divergence(b.page), [], 'the joining page matches the model')

  // Live edits flow both ways.
  await typeIn(b.page, 0, 2, 'from b')
  await until(a.page, () => window.__sheet.controller.bridge.worksheet(window.__sheet.model.sheetIds()[0]).getCell(0, 2)?.v === 'from b', null, 'page A shows page B\'s edit')
  await typeIn(a.page, 1, 2, '42')
  await until(b.page, () => window.__sheet.controller.bridge.worksheet(window.__sheet.model.sheetIds()[0]).getCell(1, 2)?.v === 42, null, 'page B shows page A\'s edit')

  // Presence: B's selection shows on A with B's name.
  await clickCell(b.page, 4, 3)
  await settle(a.page, b.page)
  await a.page.locator('[data-presence-peer="Peer B"]').waitFor({ timeout: 10_000 })

  // Concurrent edits while disconnected: A inserts a row above row 3 while B edits that row.
  await a.page.evaluate(() => window.__sheet.pause())
  await b.page.evaluate(() => window.__sheet.pause())
  await clickCell(a.page, 2, 0)
  await a.page.getByRole('menuitem', { name: 'Insert' }).click()
  await a.page.getByRole('menuitem', { name: 'Row above' }).click()
  await typeIn(b.page, 2, 1, 'edited on b')
  await settle(a.page, b.page)
  await a.page.evaluate(() => window.__sheet.resume())
  await b.page.evaluate(() => window.__sheet.resume())
  await settle(a.page, b.page)
  await settle(a.page, b.page)
  for (const page of [a.page, b.page]) {
    assert.deepEqual(await cell(page, 3, 0), { v: 7 }, 'the row moved down on both pages')
    assert.deepEqual(await cell(page, 3, 1), { v: 'edited on b' }, 'B\'s edit stays on its row')
    assert.equal(await cell(page, 2, 1), null, 'the inserted row is empty')
    assert.deepEqual(await divergence(page), [], 'both pages converge with the model')
  }
  assert.equal(await b.page.evaluate(() => window.__sheet.controller.bridge.worksheet(window.__sheet.model.sheetIds()[0]).getCell(3, 1)?.v), 'edited on b', 'Univer on B shows the merged state')

  // Plugin state made in Univer on A reaches the model and page B.
  await a.page.evaluate(() => {
    const api = window.__sheet.controller.api
    const sheet = api.getActiveWorkbook().getActiveSheet()
    const rule = sheet.newConditionalFormattingRule().whenNumberGreaterThan(6).setBackground('#FF0000').setRanges([sheet.getRange('A1:A10').getRange()]).build()
    sheet.addConditionalFormattingRule(rule)
    sheet.getRange('E1:E5').setDataValidation(api.newDataValidation().requireValueInList(['Yes', 'No']).build())
  })
  await settle(a.page, b.page)
  await until(b.page, () => {
    const sheet = window.__sheet.model.sheets()[0]
    return sheet.conditionalFormats().length === 1 && sheet.validations().length === 1
  }, null, 'conditional format and validation reach the model')
  const plugin = await b.page.evaluate(() => {
    const sheet = window.__sheet.model.sheets()[0]
    return { cf: sheet.conditionalFormats()[0].format.rule, dv: sheet.validations()[0].validation }
  })
  assert.equal(plugin.cf.type, 'cellIs')
  assert.deepEqual(plugin.cf.formulas, ['6'])
  assert.deepEqual(plugin.dv.values, ['Yes', 'No'])
  assert.deepEqual(await divergence(b.page), [], 'page B\'s Univer has the rules too')

  // Notes and threaded comments made through the model show in Univer.
  await a.page.evaluate(() => {
    const sheet = window.__sheet.controller.bridge.localModel.sheets()[0]
    sheet.setNote(0, 3, { text: 'A note' })
    sheet.addComment(1, 3, { author: 'Peer A', text: 'A comment', createdAt: new Date().toISOString() })
  })
  await settle(a.page, b.page)
  for (const page of [a.page, b.page]) assert.deepEqual(await divergence(page), [], 'notes and comments are in Univer')

  // Charts: insert from the toolbar, drawn with ECharts on both pages.
  await typeIn(a.page, 1, 2, 'Additional data')
  await clickCell(a.page, 0, 0)
  await a.page.keyboard.down('Shift')
  await clickCell(a.page, 3, 1)
  await a.page.keyboard.up('Shift')
  await a.page.getByRole('button', { name: 'Insert chart' }).click()
  const dialog = a.page.getByTestId('chart-dialog')
  await dialog.waitFor()
  await dialog.getByLabel('Chart title').fill('Totals')
  await dialog.getByRole('button', { name: 'Insert' }).click()
  await settle(a.page)
  await a.page.locator('[data-spreadsheet-chart] canvas').first().waitFor({ timeout: 10_000 })
  await b.page.locator('[data-spreadsheet-chart] canvas').first().waitFor({ timeout: 10_000 })
  const chart = await b.page.evaluate(() => window.__sheet.model.sheets()[0].drawings().find(([, drawing]) => drawing.kind === 'chart')?.[1])
  assert.equal(chart.chart.title.text, 'Totals')
  assert.equal(chart.chart.type, 'column')
  assert.ok(chart.chart.series.length >= 1)
  const chartColumn = await b.page.evaluate(() => {
    const sheet = window.__sheet.model.sheets()[0]
    return sheet.drawingPosition(sheet.drawings()[0][1]).from.col
  })
  assert.ok(chartColumn >= 3, 'inserting a chart for A:B leaves the adjacent data in C visible')
  await a.page.locator('[data-spreadsheet-chart]').first().dblclick()
  await dialog.getByLabel('Chart title').fill('Totals by month')
  await dialog.getByLabel('Vertical axis title').fill('Amount')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await until(b.page, () => window.__sheet.model.sheets()[0].drawings()[0]?.[1].chart.axes?.value?.title?.text === 'Amount', null, 'chart edits sync')
  await settle(a.page)
  await a.page.keyboard.press(`${mod}+z`)
  await until(b.page, () => window.__sheet.model.sheets()[0].drawings()[0]?.[1].chart.title.text === 'Totals', null, 'keyboard undo works immediately after closing the chart dialog')
  await settle(a.page, b.page)
  assert.equal(await a.page.evaluate(() => window.__sheet.model.sheets()[0].validations().length), 1, 'Univer does not also undo the previous validation')
  await a.page.keyboard.press(`${mod}+Shift+z`)
  await until(b.page, () => window.__sheet.model.sheets()[0].drawings()[0]?.[1].chart.title.text === 'Totals by month', null, 'redo restores the chart edit')
  await a.page.getByRole('button', { name: 'Undo' }).click()
  await until(b.page, () => window.__sheet.model.sheets()[0].drawings()[0]?.[1].chart.title.text === 'Totals', null, 'chart edit is a separate undo step')

  // Undo removes the chart everywhere.
  await clickCell(a.page, 6, 6)
  await a.page.getByRole('button', { name: 'Undo' }).click()
  await until(b.page, () => !window.__sheet.model.sheets()[0].drawings().some(([, drawing]) => drawing.kind === 'chart'), null, 'undo removes the chart')
  await b.page.locator('[data-spreadsheet-chart]').waitFor({ state: 'detached', timeout: 10_000 })

  // Freeze from View › Freeze: the panes reach the model and the other page.
  await a.page.getByRole('menuitem', { name: 'View' }).click()
  await a.page.getByRole('menuitem', { name: 'Freeze' }).click()
  await a.page.getByRole('menuitemcheckbox', { name: '1 row' }).click()
  await until(b.page, () => {
    const sheet = window.__sheet.model.sheets()[0]
    return sheet.frozen.rows === 1 && window.__sheet.controller.workbook().getActiveSheet().getFreeze().ySplit === 1
  }, null, 'freezing a row reaches page B')
  await a.page.evaluate(() => window.__sheet.controller.setFrozen(0, 0))
  await until(b.page, () => window.__sheet.model.sheets()[0].frozen.rows === 0, null, 'unfreezing reaches page B')

  // Images: inserted on page A, stored as a document asset, drawn on page B.
  const inserted = await a.page.evaluate(async () => {
    const canvas = document.createElement('canvas')
    canvas.width = 40
    canvas.height = 30
    const context = canvas.getContext('2d')
    context.fillStyle = '#3366cc'
    context.fillRect(0, 0, 40, 30)
    return window.__sheet.controller.api.getActiveWorkbook().getActiveSheet().insertImage(canvas.toDataURL('image/png'), 4, 8)
  })
  assert.equal(inserted, true, 'Univer inserts the image')
  await until(b.page, () => window.__sheet.model.sheets()[0].drawings().some(([, drawing]) => drawing.kind === 'image' && drawing.image.sha256.length === 64), null, 'the image reaches page B')
  await until(b.page, () => window.__sheet.hasImage(), null, 'page B draws the image')
  for (const page of [a.page, b.page]) assert.deepEqual(await divergence(page), [], 'the image is in Univer')
  const image = await b.page.evaluate(() => window.__sheet.model.sheets()[0].drawings().find(([, drawing]) => drawing.kind === 'image')[1])
  assert.equal(image.image.mimeType, 'image/png')
  assert.equal(image.anchor.from.dx >= 0, true)
  await clickCell(a.page, 6, 6)
  await a.page.getByRole('button', { name: 'Undo' }).click()
  await until(b.page, () => !window.__sheet.model.sheets()[0].drawings().some(([, drawing]) => drawing.kind === 'image'), null, 'undo removes the image')

  // Ctrl/Cmd+Shift+Enter commits the array formula and leaves the side panel in place.
  await a.page.evaluate(() => {
    window.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && event.shiftKey) window.arrayHandled = event.defaultPrevented
    })
  })
  await clickCell(a.page, 6, 1)
  await a.page.keyboard.type('=1+2')
  await a.page.keyboard.press(`${mod}+Shift+Enter`)
  await until(b.page, () => window.__sheet.model.sheets()[0].getCell(6, 1)?.a?.rows === 1, null, 'array entry reaches the model')
  assert.equal(await a.page.evaluate(() => window.arrayHandled), true)

  const menu = async (group, item) => {
    await a.page.getByRole('menuitem', { name: group, exact: true }).click()
    await a.page.getByRole('menuitem', { name: item, exact: true }).click()
    await settle(a.page, b.page)
  }
  const select = async (range) => {
    await a.page.evaluate((address) => { window.__sheet.controller.api.getActiveWorkbook().getActiveSheet().getRange(address).activate() }, range)
    await settle(a.page)
  }
  await a.page.evaluate(async () => {
    const { controller } = window.__sheet
    const book = controller.api.getActiveWorkbook()
    const sheet = book.getActiveSheet()
    sheet.getRange('G4:H7').setValues([['Name', 'ID'], ['Jo', 1], ['Ann', 2], ['Yen', 3]])
    sheet.setColumnWidth(6, 140)
    sheet.setRowHeightsForced(9, 1, 42)
    sheet.getRange('G10:H10').merge()
    await sheet.getRange('F1').setHyperLink('https://example.org/', 'Example')
    book.insertDefinedNameBuilder(book.newDefinedNameBuilder().setRef('Sheet1!$G$4').setName('Team').build())
    await controller.run('sheet.command.set-workbook-calculation-settings', { unitId: controller.bridge.unitId, settings: { iterativeCalculation: true, maxIterations: 25, maxChange: 0.01 } })
  })
  await settle(a.page, b.page)
  const details = await b.page.evaluate(() => {
    const { controller, model } = window.__sheet
    const sheet = model.sheets()[0]
    const book = controller.api.getActiveWorkbook()
    const grid = controller.workbook().getActiveSheet()
    return [sheet.colMeta(6)?.size, grid.getColumnWidth(6), sheet.rowMeta(9)?.size, grid.getRowHeight(9),
      !!grid.getMergedCell(9, 6), sheet.linkAt(0, 5)?.url, book.getActiveSheet().getRange('F1').getHyperLinks().length,
      sheet.getCell(0, 5)?.v, model.definedNames()[0]?.name, !!book.getDefinedName('Team'), controller.workbook().getCalculationSettings().maxIterations]
  })
  assert.deepEqual(details, [140, 140, 42, 42, true, 'https://example.org/', 1, 'Example', 'Team', true, 25])
  await select('G5:H7')
  await menu('Data', 'Sort range A to Z')
  assert.deepEqual(await cell(b.page, 4, 6), { v: 'Ann' })
  assert.equal(await b.page.evaluate(() => window.__sheet.model.sheets()[0].sortState()?.keys.length), 1)
  await select('G4:H7')
  await a.page.getByRole('button', { name: 'Create a filter' }).click()
  await until(b.page, () => !!window.__sheet.controller.api.getActiveWorkbook().getActiveSheet().getFilter(), null, 'filter reaches page B')
  await a.page.evaluate(() => {
    window.__sheet.controller.api.getActiveWorkbook().getActiveSheet().getFilter().setColumnFilterCriteria(6, { filters: { filters: ['Ann'] } })
  })
  await settle(a.page, b.page)
  assert.deepEqual(await b.page.evaluate(() => window.__sheet.controller.api.getActiveWorkbook().getActiveSheet().getFilter().getFilteredOutRows()), [5, 6])
  await a.page.getByRole('button', { name: 'Remove filter' }).click()
  await select('B15')
  await menu('View', 'Hide rows')
  assert.equal(await b.page.evaluate(() => window.__sheet.model.sheets()[0].rowMeta(14)?.hidden), true)
  await select('B14:B16')
  await menu('View', 'Unhide rows')
  assert.equal(await b.page.evaluate(() => window.__sheet.controller.workbook().getActiveSheet().getRowRawVisible(14)), true)
  await select('J14')
  await menu('Edit', 'Delete columns')
  assert.equal(await b.page.evaluate(() => window.__sheet.model.sheets()[0].colCount), 25)
  for (const page of [a.page, b.page]) {
    assert.deepEqual(await divergence(page), [])
    assert.deepEqual(await page.evaluate(() => window.__sheet.controller.bridge.stats.unsynced), {})
  }

  await select('B18')
  await menu('Insert', 'Dropdown')
  await a.page.getByRole('button', { name: 'Done', exact: true }).click()
  await until(b.page, () => window.__sheet.model.sheets()[0].validations().some(({ validation }) =>
    validation.type === 'list' && validation.values?.join(',') === 'Option 1,Option 2'), null, 'Insert Dropdown creates a list on both peers')
  for (const page of [a.page, b.page]) assert.deepEqual(await divergence(page), [])

  await a.page.getByRole('button', { name: 'Close sidebar' }).click()
  await select('C18:C19')
  await menu('Data', 'Conditional formatting')
  const sidebar = a.page.getByRole('complementary', { name: 'Sidebar panel' })
  await sidebar.getByRole('textbox').fill('Blue')
  await sidebar.getByRole('button', { name: 'Submit' }).click()
  await until(b.page, () => window.__sheet.model.sheets()[0].conditionalFormats().length === 2, null, 'a rule added through the panel syncs')
  await sidebar.getByRole('button', { name: 'Close sidebar' }).click()
  await select('C20')
  await a.page.getByRole('button', { name: 'Insert link', exact: true }).click()
  await a.page.getByRole('textbox', { name: 'Enter label' }).fill('Example')
  await a.page.getByRole('textbox', { name: 'Enter link' }).fill('https://example.com/')
  await a.page.getByRole('button', { name: 'Confirm', exact: true }).click()
  await until(b.page, () => window.__sheet.model.sheets()[0].linkAt(19, 2)?.url === 'https://example.com/', null, 'a toolbar hyperlink syncs')

  // Sheets: add, rename, and see them on the other page.
  await a.page.evaluate(() => window.__sheet.controller.run('sheet.command.insert-sheet'))
  await until(b.page, () => window.__sheet.model.sheets().length === 2, null, 'the new sheet reaches page B')
  await a.page.evaluate(() => {
    const workbook = window.__sheet.controller.api.getActiveWorkbook()
    workbook.getSheets()[0].setName('Data')
  })
  await until(b.page, () => window.__sheet.model.sheets()[0].name === 'Data' && window.__sheet.controller.workbook().getSheets()[0].getName() === 'Data', null, 'the rename reaches page B')

  await a.page.evaluate(() => {
    const book = window.__sheet.controller.api.getActiveWorkbook()
    book.getSheets()[1].setTabColor('#AA6633')
    book.moveActiveSheet(0)
  })
  await settle(a.page, b.page)
  assert.equal(await b.page.evaluate(() => window.__sheet.model.sheets()[0].tabColor), '#AA6633')
  await a.page.evaluate(() => { window.__sheet.controller.api.getActiveWorkbook().getSheets()[0].hideSheet() })
  await until(b.page, () => window.__sheet.model.sheets()[0].state === 'hidden', null, 'sheet visibility syncs')
  await a.page.evaluate(() => {
    const book = window.__sheet.controller.api.getActiveWorkbook()
    book.getSheets()[0].showSheet()
    book.deleteSheet(book.getSheets()[0])
  })
  await until(b.page, () => window.__sheet.controller.workbook().getSheets().length === 1, null, 'sheet deletion syncs')
  assert.deepEqual(await divergence(b.page), [])

  // A rebuild from the Y.Doc should keep the user's current tab.
  await a.page.evaluate(() => window.__sheet.controller.run('sheet.command.insert-sheet'))
  await until(a.page, () => window.__sheet.controller.activeSheetId() === window.__sheet.model.sheets()[1]?.id, null, 'second sheet selected')
  await a.page.evaluate(() => {
    window.__sheet.ready = false
    window.__sheet.controller.bridge.reportError(new Error('test: force a rebuild'))
  })
  await a.page.waitForFunction(() => window.__sheet?.ready && window.__sheet.cellBox(0, 0), null, { timeout: 60_000 })
  assert.ok(await a.page.evaluate(() => window.__sheet.controller.activeSheetId() === window.__sheet.model.sheets()[1]?.id))
  assert.deepEqual(await cell(a.page, 3, 1), { v: 'edited on b' })
  assert.deepEqual(await divergence(a.page), [], 'the rebuilt surface matches the model')

  for (const page of [a, b]) assert.deepEqual(page.errors.filter((message) => !/ResizeObserver/.test(message)), [], 'no page errors')

  // Narrow (the side panel) and dark: the surface mounts without errors.
  const narrow = await browser.newContext({ viewport: { width: 320, height: 640 } })
  const small = await open(`seed&room=${room}-narrow&peer=a&dark`, narrow)
  assert.equal(await small.page.evaluate(() => document.documentElement.classList.contains('univer-dark')), true, 'Univer follows dark mode')
  assert.equal(await small.page.evaluate(() => document.documentElement.scrollWidth), 320)
  await typeIn(small.page, 1, 0, 'Narrow')
  assert.deepEqual(await cell(small.page, 1, 0), { v: 'Narrow' })
  assert.deepEqual(small.errors, [])
  await narrow.close()
  const viewer = await open(`room=${room}&peer=c&readonly`)
  await typeIn(viewer.page, 0, 0, 'Blocked')
  assert.deepEqual(await cell(viewer.page, 0, 0), { v: 5 }, 'viewing cannot write through the bridge')
  assert.equal(await viewer.page.getByRole('button', { name: 'Bold', exact: true }).isDisabled(), true)
  assert.deepEqual(viewer.errors, [])
  await viewer.page.close()

  // The read-only preview of uploads: xlsx and CSV parsed in a worker, drawn as a grid.
  const previewOf = async (name, bytes) => {
    const page = await context.newPage()
    page.on('pageerror', (error) => assert.fail(`preview page error: ${error.message}`))
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(message.text().slice(0, 300))
    })
    await page.route('**/__fixture/file', (route) => route.fulfill({ status: 200, body: Buffer.from(bytes), contentType: 'application/octet-stream' }))
    await page.goto(`${origin}tests/spreadsheet-editor/preview.html?name=${encodeURIComponent(name)}`)
    await page.waitForFunction(() => document.querySelector('[data-spreadsheet-preview]') || window.__preview?.unsupported, null, { timeout: 60_000 })
    return page
  }
  const book = new Y.Doc()
  const workbook = createWorkbook(book, { sheetName: 'Totals' })
  const totals = workbook.sheets()[0]
  totals.setValues(0, 0, [['Region', 'Q1', 'Q2'], ['North', 1250.5, 980], ['South', 400, 610]])
  totals.setFormula(3, 1, 'SUM(B2:B3)')
  totals.patchStyle({ startRow: 0, startColumn: 0, endRow: 0, endColumn: 2 }, { font: { bold: true }, alignment: { rotation: 45, wrap: true } })
  totals.patchStyle({ startRow: 1, startColumn: 1, endRow: 3, endColumn: 2 }, { numFmt: '$#,##0.00' })
  totals.merge({ startRow: 5, startColumn: 0, endRow: 5, endColumn: 2 })
  totals.setValue(5, 0, 'Merged note')
  workbook.addSheet({ name: 'Second' }).setValue(0, 0, 'On the second sheet')
  totals.addDrawing({
    kind: 'chart', anchor: totals.anchorAt({ type: 'oneCell', from: { row: 2, col: 4 }, width: 400, height: 260 }),
    chart: { type: 'line', title: { text: 'Imported' }, series: [{ values: 'Totals!B2:B3' }, { values: 'Totals!C2:C3' }] },
  })
  totals.addDrawing({
    kind: 'chart', anchor: totals.anchorAt({ type: 'oneCell', from: { row: 16, col: 4 }, width: 400, height: 252 }),
    chart: { type: 'column', title: { text: 'Second chart' }, series: [{ values: 'Totals!B2:B3' }] },
  })
  const bytes = await writeXlsx(book)
  const imported = importXlsx(bytes)
  await context.route('**/__fixture/import', (route) => route.fulfill({ body: Buffer.from(imported.update) }))
  const loaded = await open('import&room=loaded')
  await loaded.page.locator('[data-spreadsheet-chart] canvas').first().waitFor({ timeout: 10_000 })
  await until(loaded.page, () => window.__sheet.controller.workbook().getActiveSheet().getRowHeight(0) > 21, null, 'rotated headers fit after import')
  assert.equal(await loaded.page.locator('.pulpo-univer [data-u-comp^="ribbon-"]:visible').count(), 0)
  assert.deepEqual(await divergence(loaded.page), [], 'multiple imported charts keep their order and anchors')
  const firstId = await loaded.page.evaluate(() => window.__sheet.model.sheets()[0].drawings()[0][0])
  await loaded.page.locator(`[data-spreadsheet-chart="${firstId}"]`).dblclick()
  const edit = loaded.page.getByTestId('chart-dialog')
  assert.equal(await edit.getByLabel('Chart title').inputValue(), 'Imported')
  await edit.getByLabel('Chart title').fill('Renamed')
  await edit.getByRole('button', { name: 'Save' }).click()
  await until(loaded.page, () => window.__sheet.model.sheets()[0].drawings()[0][1].chart.title.text === 'Renamed', null, 'imported chart edits')
  assert.equal(await loaded.page.evaluate(() => window.__sheet.model.sheets()[0].drawings()[0][1].chart.series.length), 2)
  await loaded.page.evaluate(() => { window.__sheet.controller.api.getActiveWorkbook().getActiveSheet().getRange('B1:C3').activate() })
  await loaded.page.getByRole('button', { name: 'Insert chart' }).click()
  await edit.locator('#chart-type').click()
  await loaded.page.getByRole('option', { name: 'Scatter', exact: true }).click()
  assert.equal(await edit.getByRole('switch', { name: 'Use first column as X values' }).getAttribute('aria-checked'), 'true')
  await edit.getByRole('button', { name: 'Insert' }).click()
  await until(loaded.page, () => window.__sheet.model.sheets()[0].drawings().length === 3, null, 'scatter inserted')
  const points = await loaded.page.evaluate(() => window.__sheet.model.sheets()[0].drawings().find(([, d]) => d.chart.type === 'scatter')[1].chart.series)
  assert.equal(points.length, 1)
  assert.equal(points[0].xValues, 'Totals!B2:B3')
  assert.equal(points[0].values, 'Totals!C2:C3')
  await loaded.page.evaluate(() => { window.__sheet.controller.api.getActiveWorkbook().getActiveSheet().getRange('B1:C3').activate() })
  await loaded.page.getByRole('button', { name: 'Insert chart' }).click()
  await edit.getByRole('button', { name: 'Insert' }).click()
  await until(loaded.page, () => window.__sheet.model.sheets()[0].drawings().length === 4, null, 'second chart on the same selection')
  const anchors = await loaded.page.evaluate(() => window.__sheet.model.sheets()[0].drawings().slice(-2).map(([, d]) => d.anchor.from))
  assert.notDeepEqual(anchors[0], anchors[1], 'repeated inserts leave the previous chart accessible')
  assert.deepEqual(loaded.errors, [])
  await loaded.page.close()
  book.destroy()
  const xlsx = await previewOf('Budget.xlsx', bytes)
  const sheetText = () => xlsx.locator('[data-preview-sheet]').innerText()
  assert.equal(await xlsx.evaluate(() => window.__preview.unsupported), null)
  const text = await sheetText()
  assert.match(text, /Region/)
  assert.match(text, /\$1,250\.50/, 'numbers show in their format')
  assert.match(text, /\$1,650\.50/, 'formulas show their results')
  const region = xlsx.locator('td', { hasText: 'Region' })
  assert.equal(await region.evaluate((element) => getComputedStyle(element).fontWeight), '700', 'bold survives')
  assert.equal(await xlsx.locator('td', { hasText: 'Merged note' }).getAttribute('colspan'), '3', 'merges span')
  await xlsx.getByRole('tab', { name: 'Second' }).click()
  assert.match(await sheetText(), /On the second sheet/)
  await xlsx.close()

  const csv = await previewOf('people.csv', new TextEncoder().encode('Name,Age\nAda,36\nGrace,"45"\n'))
  assert.match(await csv.locator('[data-preview-sheet]').innerText(), /Grace/)
  assert.equal(await csv.getByRole('tab').innerText(), 'people')
  await csv.close()

  const broken = await previewOf('Broken.xlsx', new TextEncoder().encode('not a zip'))
  assert.ok(await broken.evaluate(() => window.__preview.unsupported), 'a broken file falls back')
  await broken.close()

  // The forced rebuild above logs its own error; nothing else may log one.
  assert.deepEqual([...new Set(consoleErrors.filter((text) => !text.includes('test: force a rebuild')))], [], 'no console errors')
  console.log('spreadsheet editor browser tests passed')
} finally {
  await browser?.close()
  await server?.close()
  if (outDir) await rm(outDir, { recursive: true, force: true })
}

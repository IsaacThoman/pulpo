// Run with: npm run test:office-preview -w @pulpo/web
// Install the browser once with: npx playwright install chromium
//
// An uploaded Office file's view (preview, Download, Edit) against a stubbed Files API: the PDF
// rendition's progress and viewer, fallbacks and failures, the fidelity dialog's steps, and the
// narrow dark layout.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { createServer } from 'vite'

const root = new URL('..', import.meta.url).pathname

/** A PDF of `count` US Letter pages, each with a heading. */
function buildPdf(count, landscape = false) {
  const objects = []
  const pageIds = Array.from({ length: count }, (_, index) => 4 + index * 2)
  objects.push('<< /Type /Catalog /Pages 2 0 R >>')
  objects.push(`<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${count} >>`)
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
  for (let index = 0; index < count; index++) {
    const content = `BT /F1 24 Tf 72 ${landscape ? 450 : 700} Td (Quarterly report page ${index + 1}) Tj ET`
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${landscape ? '960 540' : '612 792'}] /Resources << /Font << /F1 3 0 R >> >> /Contents ${pageIds[index] + 1} 0 R >>`)
    objects.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`)
  }
  let pdf = '%PDF-1.4\n'
  const offsets = []
  objects.forEach((body, index) => {
    offsets.push(pdf.length)
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`
  })
  const xref = pdf.length
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}`
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(pdf)
}
const PDF = buildPdf(3)

let server
let browser
try {
  server = await createServer({ root, logLevel: 'error', server: { host: '127.0.0.1', port: 0 } })
  await server.listen()
  const origin = server.resolvedUrls.local[0]
  browser = await chromium.launch()

  /**
   * Opens the fixture with a stub API. `api` maps "METHOD path" (without /api/files/upload) to a
   * handler `(request, count) => ({ status?, json?, body?, delay? })`; every call is logged.
   */
  const open = async (query, api = {}, { disableWorkers = false, ...options } = {}) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, acceptDownloads: true, ...options })
    const page = await context.newPage()
    if (disableWorkers) await page.addInitScript(() => { window.Worker = undefined })
    const errors = []
    const calls = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.route('**/api/**', async (route) => {
      const request = route.request()
      const url = new URL(request.url())
      const path = url.pathname.replace('/api/files/upload', '') + url.search
      const key = `${request.method()} ${path}`
      calls.push(key)
      const handler = api[key]
      if (!handler) return route.fulfill({ status: 404, json: { error: { code: 'not_found', message: `No stub for ${key}` } } })
      const answer = handler(request, calls.filter((call) => call === key).length)
      if (answer.delay) await new Promise((resolve) => setTimeout(resolve, answer.delay))
      if (answer.json !== undefined) return route.fulfill({ status: answer.status ?? 200, json: answer.json })
      return route.fulfill({ status: answer.status ?? 200, body: answer.body, headers: answer.headers ?? {} })
    })
    await page.goto(`${origin}tests/office-preview/index.html?${query}`)
    await page.locator(new URLSearchParams(query).has('chat') ? 'input[type=file]' : '[data-office-preview]').waitFor()
    return { page, errors, calls, context }
  }
  const pdfReadyAfter = (polls, extra = {}) => (_request, count) => ({ json: count < polls ? { status: 'pending' } : { status: 'ready', url: '/api/files/upload/rendition/pdf/content', ...extra } })
  const pdfContent = () => ({ body: PDF, headers: { 'content-type': 'application/pdf' } })
  const assertFits = async (page, label) => {
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    assert.ok(overflow <= 0, `${label}: nothing sticks out sideways (${overflow}px)`)
  }

  // A legacy document with the conversion service: a progress state, then its PDF in the viewer.
  {
    const { page, errors, calls, context } = await open('name=Report.doc&converter', {
      'GET /rendition?format=pdf': pdfReadyAfter(3),
      'GET /rendition/pdf/content': pdfContent,
      'GET /rendition?format=docx': () => ({ json: { status: 'ready', url: '/api/files/upload/rendition/docx/content' } }),
      'GET /rendition/docx/content': () => ({ body: Buffer.from('PK converted'), headers: { 'content-type': 'application/octet-stream' } }),
      'GET /download': () => ({ json: { url: '/api/files/upload/content' } }),
      'GET /content': () => ({ body: Buffer.from('legacy bytes') }),
    })
    const preparing = page.locator('[data-preview-state="preparing"]')
    await preparing.waitFor()
    assert.match(await preparing.textContent(), /Preparing preview…/)
    await page.locator('[data-page-index="0"] .textLayer').getByText('Quarterly report page 1').waitFor()
    assert.equal(await preparing.count(), 0, 'the progress state gives way to the PDF')
    assert.equal(calls.filter((call) => call === 'GET /rendition?format=pdf').length, 3, 'polled until ready')
    assert.equal(calls.filter((call) => call === 'GET /rendition/pdf/content').length, 1, 'the PDF is fetched once')
    assert.equal(await page.getByText('Read-only').isVisible(), true)

    // Download › PDF saves the rendition under the upload's name; Microsoft Word the converted copy.
    await page.getByRole('button', { name: 'Download' }).click()
    assert.deepEqual(await page.getByRole('menuitem').allTextContents(), ['Original file (.doc)', 'PDF document (.pdf)', 'Microsoft Word (.docx)'])
    let download = page.waitForEvent('download')
    await page.getByRole('menuitem', { name: /PDF document/ }).click()
    assert.equal((await download).suggestedFilename(), 'Report.pdf')
    await page.getByRole('button', { name: 'Download' }).click()
    download = page.waitForEvent('download')
    await page.getByRole('menuitem', { name: /Microsoft Word/ }).click()
    assert.equal((await download).suggestedFilename(), 'Report.docx')
    assert.deepEqual(errors, [])
    await context.close()
  }

  // Losing the content request after a successful conversion can be retried in place.
  {
    const { page, context, calls, errors } = await open('name=Report.doc&converter', {
      'GET /rendition?format=pdf': pdfReadyAfter(1),
      'GET /rendition/pdf/content': (_request, count) => count === 1
        ? { status: 503, json: { error: { code: 'office_converter_busy', message: 'busy' } } }
        : pdfContent(),
    })
    await page.getByRole('button', { name: 'Try again' }).click()
    await page.locator('[data-page-index="0"] canvas').waitFor()
    assert.equal(calls.filter((call) => call === 'GET /rendition/pdf/content').length, 2)
    assert.deepEqual(errors, [])
    await context.close()
  }

  // Short landscape pages in a narrow panel. Jumps must be relative to the PDF,
  // including when several slides fit and the last slide cannot scroll to the top.
  {
    const { page, errors, context } = await open('name=Deck.ppt&converter&width=320&dark', {
      'GET /rendition?format=pdf': pdfReadyAfter(1),
      'GET /rendition/pdf/content': () => ({ ...pdfContent(), body: buildPdf(12, true) }),
    })
    const viewer = page.getByRole('document', { name: 'Deck.ppt' })
    const toolbar = page.getByRole('toolbar', { name: 'PDF' })
    await viewer.locator('canvas').first().waitFor()
    assert.ok(await toolbar.evaluate((el) => el.scrollWidth <= el.clientWidth), 'all controls fit without horizontal scrolling')
    const number = toolbar.getByLabel('Page number')
    const jump = async (target) => {
      await number.fill(String(target))
      await number.press('Enter')
      const slide = viewer.locator(`[data-page-index="${target - 1}"]`)
      await slide.locator('canvas').waitFor()
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
      assert.equal(await number.inputValue(), String(target))
      const box = await slide.boundingBox()
      const frame = await viewer.boundingBox()
      assert.ok(box.y >= frame.y && box.y + box.height <= frame.y + frame.height, `slide ${target} is fully visible`)
    }
    await jump(6)
    await jump(12)
    await jump(1)
    const width = () => viewer.locator('[data-page-index="0"]').evaluate((el) => el.clientWidth)
    const before = await width()
    await toolbar.getByRole('button', { name: 'Zoom out' }).click()
    assert.ok(await width() < before, 'Zoom out reduces even a narrow automatic fit')
    await toolbar.getByTitle('Zoom', { exact: true }).click()
    await page.getByRole('menuitemradio', { name: '400%' }).click()
    await toolbar.getByRole('button', { name: 'Zoom in' }).click()
    assert.ok(await width() > 4 * 1280)
    await toolbar.getByTitle('Zoom', { exact: true }).click()
    await page.getByRole('menuitemradio', { name: 'Fit page' }).click()
    await page.getByRole('button', { name: 'Find in document' }).click()
    const search = page.getByRole('search').getByRole('textbox')
    await search.fill('report page 9')
    await viewer.locator('[data-page-index="8"] .highlight.selected').waitFor()
    await search.press('Escape')
    await page.getByRole('search').waitFor({ state: 'detached' })
    assert.deepEqual(errors, [])
    await context.close()
  }

  // Edit on a legacy file: the dry run's progress, the fidelity report, the import's progress, a toast.
  {
    let imported = 0
    const { page, errors, context } = await open('name=Q3%20Report.doc&converter', {
      'GET /rendition?format=pdf': pdfReadyAfter(1),
      'GET /rendition/pdf/content': pdfContent,
      'GET /import-preview': (_request, count) => count === 1
        ? { delay: 400, status: 503, json: { error: { code: 'office_converter_busy', message: 'busy' } } }
        : {
          delay: 600,
          json: {
            kind: 'document', targetName: 'Q3 Report.docx', needsConverter: true, summary: '4 pages, 2 tables, 3 images',
            warnings: [{ code: 'converted', message: 'Converted' }, { code: 'renamed', message: 'Renamed' }],
            unsupported: [{ code: 'shown_as_image', message: 'Shown as images', count: 2 }, { code: 'macros_removed', message: 'Macros removed' }],
          },
        },
      'POST /import': (request) => {
        imported++
        assert.deepEqual(request.postDataJSON(), { expectedChecksum: 'checksum-1' })
        return { delay: 900, json: { node: { id: 'upload', name: 'Q3 Report.docx', kind: 'doc', docKind: 'document' }, warnings: [], unsupported: [] } }
      },
    })
    await page.locator('[data-page-index="0"] canvas').waitFor()
    // E moves to Edit.
    await page.locator('[data-office-preview]').click({ position: { x: 600, y: 400 } })
    await page.keyboard.press('e')
    assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), 'Edit')
    await page.keyboard.press('Enter')
    const dialog = page.getByRole('dialog', { name: 'Edit “Q3 Report.doc” in Pulpo?' })
    await dialog.waitFor()
    assert.equal(await dialog.getAttribute('data-import-phase'), 'checking', 'converted files show the dry run in the dialog')
    await dialog.getByRole('progressbar').waitFor()
    // The service was busy: the step fails in place and can be tried again.
    await dialog.getByRole('alert').getByText('The converter is busy. Try again in a moment.').waitFor()
    await dialog.getByRole('button', { name: 'Try again' }).click()
    await dialog.getByRole('group', { name: 'Renamed from Q3 Report.doc to Q3 Report.docx' }).waitFor()
    assert.equal(await dialog.getAttribute('data-import-phase'), 'review')
    assert.match(await dialog.textContent(), /4 pages, 2 tables, 3 images/)
    assert.deepEqual(await dialog.getByRole('region', { name: "What isn't kept" }).getByRole('listitem').allTextContents(), [
      "2 items (such as SmartArt, charts, or equations) are kept as pictures you can't edit.",
      'Macros are removed. Pulpo never runs them.',
    ])
    assert.match(await dialog.textContent(), /The original “Q3 Report.doc” is kept for 30 days/)
    await assertFits(page, 'review dialog')
    await dialog.getByRole('button', { name: 'Edit as document' }).click()
    await dialog.getByText('Turning “Q3 Report.doc” into “Q3 Report.docx”…').waitFor()
    assert.equal(await dialog.getByRole('button', { name: 'Cancel' }).isDisabled(), true, 'an import under way can’t be cancelled')
    await page.keyboard.press('Escape')
    assert.equal(await dialog.isVisible(), true, 'nor closed with Escape')
    await dialog.waitFor({ state: 'detached' })
    assert.equal(imported, 1)
    const confirmation = page.getByRole('status').getByText('Converted to “Q3 Report.docx”')
    await confirmation.waitFor()
    await page.setViewportSize({ width: 375, height: 667 })
    assert.ok(await confirmation.evaluate((el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight), 'the converted name fits beside Download original')
    assert.equal(await page.getByRole('button', { name: 'Download original' }).isVisible(), true)
    assert.deepEqual(errors, [])
    await context.close()
  }

  // Without the conversion service: a modern file falls back to the browser renderer (not built
  // yet for documents, so the card), a legacy one says why, and Edit says why it's off.
  {
    const { page, errors, calls, context } = await open('name=Contract.docx', {
      'GET /import-preview': () => ({ json: { kind: 'document', targetName: 'Contract.docx', needsConverter: false, summary: '', warnings: [], unsupported: [] } }),
      'POST /import': () => ({ json: { node: { id: 'upload', name: 'Contract.docx', kind: 'doc', docKind: 'document' }, warnings: [], unsupported: [] } }),
    })
    const card = page.locator('[data-preview-state="unavailable"]')
    await card.waitFor()
    assert.match(await card.textContent(), /Contract\.docx.*Word document · 47 KiB/)
    assert.equal(calls.some((call) => call.includes('rendition')), false, 'no rendition is asked for without a converter')
    await page.getByRole('button', { name: 'Download' }).first().click()
    const pdf = page.getByRole('menuitem', { name: /PDF document/ })
    assert.equal(await pdf.getAttribute('aria-disabled'), 'true')
    assert.match(await pdf.textContent(), /Not available on this server/)
    await page.keyboard.press('Escape')
    // Nothing changes: Edit imports straight away, without a dialog.
    const imported = page.waitForResponse((response) => response.request().method() === 'POST' && response.url().endsWith('/import'))
    await card.getByRole('button', { name: 'Edit' }).click()
    await imported
    await page.waitForFunction(() => !document.querySelector('[role="dialog"]'))
    assert.ok(calls.includes('POST /import'))
    assert.deepEqual(errors, [])
    await context.close()

    const legacy = await open('name=Budget.xls')
    await legacy.page.getByText("Previews of XLS files need the conversion service, which isn't set up on this server. Download the file to open it.").waitFor()
    assert.equal(await legacy.page.getByRole('button', { name: 'Edit' }).first().isDisabled(), true)
    await legacy.context.close()
  }

  // A spreadsheet whose renderer can't show it gets its bounded PDF, which says it is cut short;
  // a damaged one says so, without Try again.
  {
    const sheet = await open('name=Budget.xlsx&converter', {
      'GET /download': () => ({ json: { url: '/api/files/upload/content' } }),
      'GET /content': () => ({ body: Buffer.from('PK workbook') }),
      'GET /rendition?format=pdf': pdfReadyAfter(1, { truncated: true }),
      'GET /rendition/pdf/content': pdfContent,
    })
    await sheet.page.getByRole('note').getByText('This preview shows only the first pages of the spreadsheet. Download it or edit it to see all of it.').waitFor()
    await sheet.page.locator('[data-page-index="0"] canvas').waitFor()
    await sheet.context.close()

    const damaged = await open('name=Deck.pptx&converter', {
      'GET /download': () => ({ json: { url: '/api/files/upload/content' } }),
      'GET /content': () => ({ body: Buffer.from('PK deck') }),
      'GET /rendition?format=pdf': () => ({ json: { status: 'failed', code: 'office_conversion_failed', error: 'Damaged' } }),
    })
    await damaged.page.getByText("This file couldn't be read. It may be damaged. Download the file to open it.").waitFor()
    assert.equal(await damaged.page.getByRole('button', { name: 'Try again' }).count(), 0)
    await damaged.context.close()

    // A busy service is worth another go.
    let recovered = false
    const busyHandler = () => ({ json: recovered ? { status: 'ready', url: '/api/files/upload/rendition/pdf/content' } : { status: 'failed', code: 'office_converter_busy', error: 'Busy' } })
    const busy = await open('name=Deck.ppt&converter', {
      'GET /rendition?format=pdf': busyHandler,
      'GET /rendition?format=pdf&retry=1': busyHandler,
      'GET /rendition/pdf/content': pdfContent,
    })
    await busy.page.getByText('The converter is busy right now. Download the file to open it.').waitFor()
    recovered = true
    await busy.page.getByRole('button', { name: 'Try again' }).click()
    await busy.page.locator('[data-page-index="0"] canvas').waitFor()
    assert.ok(busy.calls.includes('GET /rendition?format=pdf&retry=1'))
    await busy.context.close()
  }

  // CSV: the spreadsheet grid keeps the first row as data. The plain table fallback
  // uses it as headers when the browser can't start the spreadsheet worker.
  {
    const csv = {
      'GET /download': () => ({ json: { url: '/api/files/upload/content' } }),
      'GET /content': () => ({ body: Buffer.from('Region,Units\nNorth,12\nSouth,30\n'), headers: { 'content-type': 'text/csv' } }),
    }
    const grid = await open('name=sales.csv', csv)
    const sheet = grid.page.locator('[data-spreadsheet-preview]')
    await sheet.getByRole('cell', { name: 'Units' }).waitFor()
    assert.ok(await sheet.getByRole('columnheader', { name: 'B', exact: true }).isVisible())
    assert.ok(await sheet.getByRole('cell', { name: 'South' }).isVisible())
    assert.deepEqual(grid.errors, [])
    await grid.context.close()

    const { page, errors, context } = await open('name=sales.csv', csv, { disableWorkers: true })
    await page.getByRole('columnheader', { name: 'Units' }).waitFor()
    assert.equal(await page.getByRole('cell', { name: 'South' }).isVisible(), true)
    assert.deepEqual(errors, [])
    await context.close()
  }

  // The side panel's width, dark: the preview, the header, and the dialog all fit.
  {
    const { page, errors, context } = await open('name=Report.odt&converter&width=320&dark', {
      'GET /rendition?format=pdf': pdfReadyAfter(1),
      'GET /rendition/pdf/content': pdfContent,
      'GET /import-preview': () => ({
        json: { kind: 'document', targetName: 'A very long report name that keeps going.docx', needsConverter: true, summary: '1 page', warnings: [{ code: 'converted', message: 'c' }], unsupported: [] },
      }),
    }, { viewport: { width: 320, height: 640 } })
    await page.locator('[data-page-index="0"] canvas').waitFor()
    await assertFits(page, 'narrow preview')
    assert.equal(await page.getByText('Read-only').isVisible(), false, 'the label folds away when narrow')
    await page.getByRole('button', { name: 'Edit' }).first().click()
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('group', { name: /Renamed from/ }).waitFor()
    const box = await dialog.boundingBox()
    assert.ok(box && box.x >= 0 && box.x + box.width <= 320, 'the dialog fits the width')
    await assertFits(page, 'narrow dialog')
    assert.deepEqual(errors, [])
    await context.close()
  }

  // Escape belongs to Find first, then the attachment dialog.
  {
    const { page, errors, context } = await open('chat&dark', {}, { viewport: { width: 375, height: 667 } })
    const picker = page.locator('input[type=file]')
    await picker.setInputFiles({ name: 'Report.pdf', mimeType: 'application/pdf', buffer: PDF })
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('button', { name: 'Find in document' }).click()
    const search = dialog.getByRole('search').getByRole('textbox')
    await search.fill('quarterly')
    await dialog.locator('.highlight.selected').waitFor()
    await search.press('Escape')
    await search.waitFor({ state: 'detached' })
    assert.ok(await dialog.isVisible())
    assert.equal(await dialog.locator('.highlight').count(), 0)
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'detached' })
    await picker.setInputFiles({ name: 'Budget.xlsx', mimeType: 'application/octet-stream', buffer: Buffer.from('workbook') })
    const title = dialog.getByRole('heading', { name: 'Budget.xlsx' })
    assert.ok(await title.evaluate((el) => el.scrollWidth <= el.clientWidth), 'the file name fits above the description')
    assert.deepEqual(errors, [])
    await context.close()
  }

  // Long unbroken names and an import error on a phone. The retry reason should
  // be visible without scrolling back through the entire fidelity report.
  {
    const name = 'QuarterlyReportForInternationalOperationsAndCustomerSuccess2026.doc'
    const { page, errors, context } = await open(`name=${name}&converter&dark`, {
      'GET /rendition?format=pdf': pdfReadyAfter(1),
      'GET /rendition/pdf/content': pdfContent,
      'GET /import-preview': () => ({
        json: {
          kind: 'document', targetName: name + 'x', needsConverter: true, summary: '1 page',
          warnings: [{ code: 'converted', message: 'c' }, { code: 'fonts_substituted', message: 'f' }],
          unsupported: [{ code: 'shown_as_image', message: 'i' }],
        },
      }),
      'POST /import': () => ({ status: 503, json: { error: { code: 'office_converter_busy', message: 'busy' } } }),
    }, { viewport: { width: 375, height: 667 } })
    await page.getByRole('button', { name: 'Edit' }).first().click()
    const dialog = page.getByRole('dialog')
    const note = dialog.getByText(/is kept for 30 days/)
    await note.scrollIntoViewIfNeeded()
    assert.ok(await note.evaluate((el) => el.scrollWidth <= el.clientWidth), 'the original name wraps')
    await dialog.getByRole('button', { name: 'Edit as document' }).click()
    const alert = dialog.getByRole('alert')
    await alert.waitFor()
    assert.ok(await alert.evaluate((el) => {
      const box = el.getBoundingClientRect()
      const frame = el.parentElement.getBoundingClientRect()
      return box.top >= frame.top && box.bottom <= frame.bottom
    }), 'the error is in view')
    assert.deepEqual(errors, [])
    await context.close()
  }

  console.log('office preview browser tests passed')
} finally {
  await browser?.close()
  await server?.close()
}

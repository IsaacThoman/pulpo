// Run with: npm run test:pdf-viewer -w @pulpo/web
// Pass --build to run the production bundle as the desktop app does: under its content security
// policy (no eval, no WebAssembly) and with WebAssembly turned off.
// Install the browser once with: npx playwright install chromium
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright'
import { build, createServer, preview } from 'vite'

const root = new URL('..', import.meta.url).pathname
const production = process.argv.includes('--build')
let server
let outDir
let browser
try {
  if (production) {
    outDir = await mkdtemp(path.join(os.tmpdir(), 'pulpo-pdf-viewer-'))
    await build({ root, logLevel: 'error', build: { outDir, rollupOptions: { input: { fixture: `${root}tests/pdf-viewer/index.html` } } } })
    const security = await readFile(new URL('../../desktop/src/security.ts', import.meta.url), 'utf8')
    const csp = /export const RENDERER_CSP = "([^"]+)"/.exec(security)?.[1]
    assert.ok(csp?.includes("script-src 'self';"), 'the desktop renderer CSP must be readable')
    server = await preview({
      root,
      logLevel: 'error',
      build: { outDir },
      preview: { host: '127.0.0.1', port: 0 },
      plugins: [{
        name: 'desktop-csp',
        configurePreviewServer(preview) {
          preview.middlewares.use((request, response, next) => {
            response.setHeader('Content-Security-Policy', csp)
            next()
          })
        },
      }],
    })
  } else {
    server = await createServer({ root, logLevel: 'error', server: { host: '127.0.0.1', port: 0 } })
    await server.listen()
  }
  const origin = server.resolvedUrls.local[0]
  browser = await chromium.launch()

  const open = async (query = '', options = {}) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, ...options })
    const page = await context.newPage()
    const errors = []
    const violations = []
    page.on('pageerror', (error) => errors.push(error.message))
    page.on('console', (message) => { if (/Content Security Policy|Refused to/.test(message.text())) violations.push(message.text()) })
    const flags = production ? ['desktop'] : []
    const search = [query.replace(/^\?/, ''), ...flags].filter(Boolean).join('&')
    const response = await page.goto(`${origin}tests/pdf-viewer/index.html${search ? `?${search}` : ''}`)
    if (production) assert.match(response.headers()['content-security-policy'] ?? '', /script-src 'self';/, 'served under the desktop CSP')
    return { page, errors, violations }
  }
  const pageBox = (page, index) => page.locator(`[data-page-index="${index}"]`)
  // Whether a page's canvas has been drawn, and the colour at a point of it (in CSS pixels).
  const pixel = (page, index, x, y) => pageBox(page, index).locator('canvas').evaluate((canvas, [x, y]) => {
    const ratio = canvas.width / canvas.getBoundingClientRect().width
    const data = canvas.getContext('2d').getImageData(Math.round(x * ratio), Math.round(y * ratio), 1, 1).data
    return [...data.slice(0, 3)]
  }, [x, y])

  // Wide, HiDPI: pages are drawn sharp, with selectable text, and only near the view.
  {
    const { page, errors, violations } = await open('', { deviceScaleFactor: 2 })
    const first = pageBox(page, 0)
    await first.locator('canvas').waitFor()
    await first.locator('.textLayer').getByText('Hello Pulpo page 1').waitFor()
    assert.equal(await page.getByRole('region').count(), 30, 'every page has its place')
    assert.equal(await pageBox(page, 25).locator('canvas').count(), 0, 'far pages are not drawn')
    const [cssWidth, canvasWidth] = await first.locator('canvas').evaluate((canvas) => [canvas.getBoundingClientRect().width, canvas.width])
    assert.ok(Math.abs(canvasWidth / cssWidth - 2) < 0.05, `canvas at the screen's density (${canvasWidth}/${cssWidth})`)
    // Automatic zoom: the page fits the width up to 125 %.
    assert.equal(await page.getByRole('button', { name: /^Zoom,/ }).textContent(), '125%')
    // The blue block at 1 in from the left, 3 in up from the bottom, drawn on white.
    const scale = cssWidth / 816
    assert.deepEqual(await pixel(page, 0, 200 * scale, 400 * scale), [26, 102, 230])
    assert.deepEqual(await pixel(page, 0, 20 * scale, 20 * scale), [255, 255, 255])

    // Text is selectable and copies as text.
    const heading = first.locator('.textLayer').getByText('Hello Pulpo page 1')
    await heading.selectText()
    assert.equal(await page.evaluate(() => getSelection().toString().trim()), 'Hello Pulpo page 1')

    // Find: Ctrl/Cmd+F, every match counted, Enter to the next, scrolled into view.
    await page.locator('[role=document]').click({ position: { x: 5, y: 5 } })
    await page.keyboard.press('ControlOrMeta+f')
    const find = page.getByRole('textbox', { name: 'Find in document' })
    await find.waitFor()
    await find.fill('lazy dog 2')
    await page.getByText('1 of 11').waitFor()
    await find.fill('page 27')
    await page.getByText('1 of 1').waitFor()
    const selected = pageBox(page, 26).locator('.highlight.selected')
    await selected.waitFor()
    assert.equal(await selected.textContent(), 'page 27')
    assert.ok(await selected.isVisible() && (await selected.boundingBox()).y < 900, 'the match is scrolled into view')
    await find.fill('LAZY DOG 1')
    await page.getByText('1 of 11').waitFor()
    await page.getByRole('button', { name: 'Match case' }).click()
    await page.getByText('No results').waitFor()
    await page.getByRole('button', { name: 'Match case' }).click()
    await page.getByText('1 of 11').waitFor()
    await find.press('Enter')
    await page.getByText('2 of 11').waitFor()
    await find.press('Shift+Enter')
    await find.press('Shift+Enter')
    await page.getByText('11 of 11').waitFor()
    await find.press('Escape')
    assert.equal(await find.count(), 0)
    assert.equal(await page.locator('.highlight').count(), 0, 'closing find clears the highlights')

    // Zoom: buttons, the list, keys; the page under view stays in view.
    const pageNumber = page.getByRole('textbox', { name: 'Page number' })
    await pageNumber.fill('12')
    await pageNumber.press('Enter')
    assert.equal(await pageNumber.inputValue(), '12')
    await page.getByRole('button', { name: 'Zoom in' }).click()
    assert.equal(await page.getByRole('button', { name: /^Zoom,/ }).textContent(), '150%')
    await pageBox(page, 11).locator('canvas').waitFor()
    assert.equal(await pageNumber.inputValue(), '12', 'zooming keeps the current page')
    await page.getByRole('button', { name: /^Zoom,/ }).click()
    await page.getByRole('menuitemradio', { name: 'Fit page' }).click()
    const fitted = await pageBox(page, 11).boundingBox()
    assert.ok(fitted.height <= 900, 'the whole page fits')
    await page.locator('[role=document]').focus()
    await page.keyboard.press('ControlOrMeta+0')
    assert.equal(await page.getByRole('button', { name: /^Zoom,/ }).textContent(), '125%')
    await page.getByRole('button', { name: 'Rotate' }).click()
    const turned = await pageBox(page, 11).boundingBox()
    assert.ok(turned.width > turned.height, 'rotated pages lie sideways')

    // Thumbnails go to their page.
    await page.getByRole('button', { name: 'Show pages' }).click()
    const thumbnails = page.getByRole('navigation', { name: 'Pages' })
    await thumbnails.getByRole('button', { name: 'Page 1', exact: true }).locator('canvas').waitFor()
    await thumbnails.getByRole('button', { name: 'Page 3', exact: true }).click()
    assert.equal(await pageNumber.inputValue(), '3')
    assert.equal(await thumbnails.getByRole('button', { name: 'Page 3', exact: true }).getAttribute('aria-current'), 'page')
    assert.deepEqual(errors, [])
    assert.deepEqual(violations, [])
  }

  // The side panel's width in dark mode: the page stays white and nothing overflows.
  {
    const { page, errors, violations } = await open('width=320&dark&pages=3', { viewport: { width: 320, height: 640 } })
    const first = pageBox(page, 0)
    await first.locator('.textLayer').getByText('Hello Pulpo page 1').waitFor()
    assert.equal(await first.evaluate((element) => getComputedStyle(element).backgroundColor), 'rgb(255, 255, 255)')
    const box = await first.boundingBox()
    assert.ok(box.x >= 0 && box.x + box.width <= 320, 'the page fits the width')
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320, 'nothing overflows the page')
    assert.equal(await page.getByRole('button', { name: 'Show pages' }).isVisible(), false, 'no room for thumbnails')
    assert.deepEqual(await pixel(page, 0, 4, 4), [255, 255, 255])
    assert.deepEqual(errors, [])
    assert.deepEqual(violations, [])
  }

  // Slides (landscape pages) open whole, as Office and pdf.js's own viewer show them, even in a
  // short wide view where fitting the width would cut the slide off.
  {
    const { page, errors } = await open('landscape&pages=4', { viewport: { width: 1280, height: 600 } })
    const first = pageBox(page, 0)
    await first.locator('.textLayer').getByText('Hello Pulpo page 1').waitFor()
    const box = await first.boundingBox()
    const view = await page.locator('[data-page-index="0"]').evaluate((element) => {
      let scroller = element.parentElement
      while (scroller && getComputedStyle(scroller).overflowY !== 'auto' && getComputedStyle(scroller).overflowY !== 'scroll') scroller = scroller.parentElement
      return scroller.getBoundingClientRect().toJSON()
    })
    assert.ok(box.y >= view.y && box.y + box.height <= view.y + view.height + 1, `the whole slide is in view (${box.height} of ${view.height} px)`)
    assert.notEqual(await page.getByRole('button', { name: /^Zoom,/ }).textContent(), '125%')
    assert.deepEqual(errors, [])
  }

  // Files that aren't PDFs say so.
  {
    const { page, errors } = await open('broken')
    await page.getByText("This PDF is damaged or isn't a PDF, so it can't be shown.").waitFor()
    assert.deepEqual(errors, [])
  }
  console.log(`pdf viewer: renders, selects, finds, zooms, and fits narrow views${production ? ' under the desktop CSP' : ''}`)
} finally {
  await browser?.close()
  await server?.close()
  if (outDir) await rm(outDir, { recursive: true, force: true })
}

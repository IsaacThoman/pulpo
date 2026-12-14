// Exercises the native host's exact HTML and JSON protocol with network access disabled.
// Run after build:editor with node scripts/test-editor-pages.mjs [chromium|webkit].
import { readFileSync } from 'node:fs'
import { strict as assert } from 'node:assert'
import { chromium, webkit } from 'playwright'
import * as Y from 'yjs'
import { initializeDocument } from '@pulpo/office/document'
import { createWorkbook, Workbook } from '@pulpo/office/spreadsheet'
import { initializeDeck, presentationText } from '@pulpo/office/presentation'
import { OFFICE_LAYOUTS } from '@pulpo/office/kinds'

const browser = await (process.argv[2] === 'webkit' ? webkit : chromium).launch({ executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH })
try {
  for (const [kind, initialize] of Object.entries({ document: initializeDocument, presentation: initializeDeck, spreadsheet: createWorkbook })) {
    const page = await browser.newPage({ viewport: { width: 375, height: 560 }, hasTouch: true, isMobile: true })
    const errors = []
    page.on('pageerror', (error) => { console.error(error.message.slice(0, 450)); errors.push(error.message) })
    page.on('console', (message) => { if (message.type() === 'error') console.error(message.text().slice(0, 350)) })
    // WebKit also routes local Blob URLs through Playwright's request interceptor.
    await page.route('**/*', (route) => route.request().url().startsWith('blob:') ? route.continue() : route.abort())
    await page.evaluate(() => {
      window.events = []
      window.revoked = []
      const revoke = URL.revokeObjectURL.bind(URL)
      URL.revokeObjectURL = (url) => { window.revoked.push(url); revoke(url) }
      window.pulpoEditorAndroid = { postMessage(data) { window.events.push(JSON.parse(data)) } }
    })
    await page.setContent(readFileSync(new URL('../editor/dist/' + kind + '/index.html', import.meta.url), 'utf8'))
    const doc = new Y.Doc()
    initialize(doc)
    const send = (message) => page.evaluate((data) => window.pulpoEditor.receive(data), JSON.stringify({ session: 1, ...message }))
    const command = (command, args) => send({ type: 'command', command, args })
    const state = () => page.evaluate(() => window.events.findLast((event) => event.type === 'state')?.state)
    const wait = async (fn) => {
      try { await page.waitForFunction(fn, undefined, { timeout: 7500 }) }
      catch (error) { console.error(await page.evaluate(() => window.events.filter((event) => event.type !== 'update').slice(-5))); throw error }
    }
    const image = { sha256: 'e'.repeat(64), width: 50, height: 50, mimeType: 'image/png' }
    const sendImage = async () => {
      await command('image', { image })
      await wait(() => window.events.some((event) => event.type === 'assetRequest'))
      const pixel = await page.evaluate(() => document.createElement('canvas').toDataURL())
      await send({ type: 'assetResponse', sha256: image.sha256, data: pixel.slice(0, 51), done: false })
      await send({ type: 'assetResponse', sha256: image.sha256, data: pixel.slice(51), done: true })
    }
    const init = { type: 'init', kind, locale: 'en-US', user: { name: 'Test', color: '#123456' }, editable: true, placeholder: 'Text',
      theme: { background: '#fff', foreground: '#111', muted: '#eee', primary: '#246', border: '#ddd', fontSize: 17, bottomPadding: 0 },
      update: Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64') }
    await send(init)
    await wait(() => window.events.some((event) => event.type === 'state'))
    if (kind === 'document') {
      await send({ type: 'focus', at: 'start' })
      await page.locator('[contenteditable=true]').first().click()
      await page.keyboard.type('Hello')
      const before = await page.evaluate(() => window.pulpoEditorState())
      await command('spacing', { value: '-1' })
      await command('fontSize', { value: 'Infinity' })
      assert.equal(await page.evaluate(() => window.pulpoEditorState()), before)
      await command('find', { value: 'Hello' })
      await wait(() => window.events.some((event) => event.state?.matches === 1))
      await command('clearFind')
      await command('suggest')
      await page.keyboard.type('!')
      await wait(() => window.events.some((event) => event.type === 'suggestions' && event.count > 0))
      await send({ type: 'review', action: 'acceptAll' })
      await command('suggest')
      await sendImage()
      await wait(() => [...document.images].some((image) => image.src.startsWith('blob:') && image.complete && image.naturalWidth > 0))
      await command('print')
      await wait(() => window.events.some((event) => event.state?.print))
      await command('table')
      await wait(() => document.querySelector('table'))
    } else if (kind === 'presentation') {
      await command('addSlide')
      assert.equal((await state()).slides.length, 2)
      await command('textBox')
      await page.keyboard.type('Hello')
      await command('notes', { id: (await state()).slideId, value: 'Test notes' })
      await command('image', { image: { ...image, width: 0, height: 0, sha256: 'a'.repeat(64) } })
      await sendImage()
      await wait(() => document.querySelector('[href^="blob:"], [src^="blob:"]'))
      await send({ type: 'present' })
      assert.ok((await state()).presenting)
      await page.touchscreen.tap(300, 250)
      await wait(() => window.events.some((event) => event.type === 'presentEnd'))
    } else {
      if (browser.browserType().name() === 'chromium') {
        const client = await page.context().newCDPSession(page)
        const touch = (type, y) => client.send('Input.dispatchTouchEvent', { type, touchPoints: y ? [{ x: 160, y }] : [] })
        const tapCell = async () => {
          await page.touchscreen.tap(160, 160)
          await page.waitForTimeout(160)
          return (await state()).row
        }
        const before = await tapCell()
        await touch('touchStart', 380)
        for (let y = 370; y >= 120; y -= 20) await touch('touchMove', y)
        await touch('touchEnd')
        const after = await tapCell()
        assert.ok(before > 0 && after > before, 'drag should pan the grid from row ' + before + ' to a later row, got ' + after)
        await command('goTo', { value: 'A1' })
      }
      const zoom = (await state()).zoom
      await command('zoom', { value: '0' })
      await command('zoom', { value: 'NaN' })
      await command('cell', { value: '=2+3', row: 0, col: 0 })
      await wait(() => window.events.some((event) => event.state?.raw === '=2+3'))
      await wait(() => !window.events.findLast(e => e.type === 'state').state.disabled.includes('undo'))
      assert.equal((await state()).zoom, zoom)
      assert.ok((await state()).disabled.includes('redo'))
      await command('undo')
      await wait(() => !window.events.findLast(e => e.type === 'state').state.disabled.includes('redo'))
      assert.ok((await state()).disabled.includes('undo'))
      await command('redo')
      await wait(() => window.events.findLast(e => e.type === 'state').state.raw === '=2+3')
      await command('cell', { value: 'Needle', row: 1, col: 0 })
      await command('find', { value: 'Needle' })
      await wait(() => window.events.some((event) => event.state?.matches === 1))
      await command('replaceAll', { value: 'Replaced' })
      await page.waitForTimeout(150)
      await command('clearFind')
      await command('addSheet')
      await wait(() => window.events.some((event) => event.state?.sheets?.length === 2))
      await wait(() => [...document.querySelectorAll('canvas')].some(el => el.offsetWidth > 250 && el.offsetHeight > 350))
    }
    await send({ type: 'sync', requestId: 'flush', stateVector: Buffer.from(Y.encodeStateVector(doc)).toString('base64') })
    await wait(() => window.events.some((event) => event.type === 'update' && event.requestId === 'flush'))
    const merged = new Y.Doc()
    Y.applyUpdate(merged, Buffer.from(await page.evaluate(() => window.pulpoEditorState()), 'base64'))
    assert.ok(OFFICE_LAYOUTS[kind].hasContent(merged))
    if (kind === 'presentation') assert.match(JSON.stringify(merged.getMap('slides').toJSON()), /e{64}/)
    if (kind === 'document') assert.match(merged.getXmlFragment('body').toString(), /Hello/)
    if (kind === 'presentation') {
      assert.doesNotMatch(JSON.stringify(merged.getMap('slides').toJSON()), /a{64}/)
      assert.match(presentationText(merged), /Hello/)
      assert.match(JSON.stringify(merged.getMap('slides').toJSON()), /Test notes/)
    }
    if (kind === 'spreadsheet') {
      assert.equal(new Workbook(merged).sheets().length, 2)
      assert.match(JSON.stringify(merged.getMap('sheets').toJSON()), /Replaced/)
      assert.match(JSON.stringify(merged.getMap('sheets').toJSON()), /2\+3/)
    }
    if (kind !== 'spreadsheet') {
      await send({ ...init, session: 2 })
      assert.equal(await page.evaluate(() => window.revoked.filter(url => url.startsWith('blob:')).length), 1)
    }
    assert.deepEqual(await page.evaluate(() => window.events.filter((event) => event.type === 'error')), [])
    assert.deepEqual(errors, [])
    console.log(kind, 'passed')
    await page.close()
  }
} finally { await browser.close() }

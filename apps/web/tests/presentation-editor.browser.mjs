// Run with: npm run test:presentation-editor -w @pulpo/web
// Install the browser once with: npx playwright install chromium
//
// The presentation editor in Chromium: typing into placeholders, inserting a text box and a shape,
// moving and resizing with undo, new slides from the layout picker, changing a layout, speaker
// notes, the slide show, and two pages editing one Y.Doc with presence.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { createServer } from 'vite'

const root = new URL('..', import.meta.url).pathname
const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
let server
let browser
try {
  server = await createServer({
    root,
    logLevel: 'error',
    server: { host: '127.0.0.1', port: Number(process.env.PULPO_PRESENTATION_TEST_PORT ?? 0), strictPort: true },
    optimizeDeps: { entries: ['tests/presentation-editor/fixture.tsx'] },
  })
  await server.listen()
  const origin = server.resolvedUrls.local[0]
  browser = await chromium.launch()
  const context = await browser.newContext({ viewport: { width: 1360, height: 860 } })

  const open = async (query) => {
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.goto(`${origin}tests/presentation-editor/index.html?${query}`)
    await page.waitForFunction(() => window.__deck?.ready, null, { timeout: 120_000 })
    await page.waitForSelector('[data-stage] [data-element-id]')
    return { page, errors }
  }
  const until = async (page, fn, arg, message) => {
    try {
      await page.waitForFunction(fn, arg, { timeout: 10_000 })
    } catch {
      assert.fail(message)
    }
  }
  const deck = (page) => page.evaluate(() => window.__deck.deck())
  const text = (page, slideId, elementId) => page.evaluate(([s, e]) => window.__deck.text(s, e), [slideId, elementId])
  const box = async (page, id) => {
    const found = await page.evaluate((elementId) => window.__deck.box(elementId), id)
    assert.ok(found, `element ${id} is drawn`)
    return found
  }
  const center = (rect) => ({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 })
  const drag = async (page, from, to) => {
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(from.x + (to.x - from.x) / 2, from.y + (to.y - from.y) / 2, { steps: 4 })
    await page.mouse.move(to.x, to.y, { steps: 4 })
    await page.mouse.up()
  }
  const selection = (page) => page.evaluate(() => window.__deck.controller.state.getState().selection)
  const slideHost = async (page) => {
    const rect = await page.locator('[data-stage] [data-slide-host]').boundingBox()
    assert.ok(rect, 'the slide is on screen')
    return rect
  }
  const scaleOf = async (page) => (await slideHost(page)).width / ((await deck(page)).size.cx / 9525)
  const element = async (page, slideId, id) => (await deck(page)).slides.find((slide) => slide.id === slideId).elements.find((item) => item.id === id)

  const room = `r${Date.now()}`
  const a = await open(`seed&room=${room}&peer=a`)
  const first = (await deck(a.page)).slides[0]
  assert.equal((await a.page.locator('[data-slide-list="strip"] [role="option"]').count()), 1, 'the filmstrip shows the one slide')

  // Typing into the title placeholder in place.
  const title = first.elements.find((item) => item.placeholder?.type === 'ctrTitle' || item.placeholder?.type === 'title')
  assert.ok(title, 'the first slide has a title placeholder')
  assert.ok(await a.page.getByText('Click to add title').isVisible(), 'empty placeholders prompt')
  await a.page.mouse.click(...Object.values(center(await box(a.page, title.id))))
  await a.page.waitForSelector('[data-text-layer] .ProseMirror:focus')
  await a.page.keyboard.type('Quarterly plan')
  await a.page.keyboard.press(`${mod}+a`)
  const bold = a.page.getByRole('button', { name: 'Bold', exact: true })
  await bold.click()
  assert.equal(await bold.getAttribute('aria-pressed'), 'true', 'Select All reads formatting from the first selected character')
  await bold.click()
  assert.equal(await bold.getAttribute('aria-pressed'), 'false', 'bold toggles back off')
  await a.page.keyboard.press('Escape')
  assert.equal(await text(a.page, first.id, title.id), 'Quarterly plan')
  assert.equal(await a.page.locator('[data-text-layer] .ProseMirror').count(), 0, 'Escape stops editing')

  // A text box drawn with the Text box tool, typed into right away.
  const host = await slideHost(a.page)
  await a.page.getByRole('button', { name: 'Text box' }).click()
  await drag(a.page, { x: host.x + host.width * 0.1, y: host.y + host.height * 0.78 }, { x: host.x + host.width * 0.4, y: host.y + host.height * 0.86 })
  await a.page.waitForSelector('[data-text-layer] .ProseMirror:focus')
  await a.page.keyboard.type('Hello world')
  await a.page.keyboard.press('Escape')
  const [textBox] = await selection(a.page)
  assert.ok(textBox, 'the new text box stays selected')
  assert.equal(await text(a.page, first.id, textBox), 'Hello world')

  // Moving it by dragging (within a snap's reach of the exact distance).
  const scale = await scaleOf(a.page)
  const before = (await element(a.page, first.id, textBox)).xfrm
  const start = center(await box(a.page, textBox))
  await drag(a.page, start, { x: start.x + 90, y: start.y - 60 })
  const moved = (await element(a.page, first.id, textBox)).xfrm
  const tolerance = (8 / scale) * 9525
  assert.ok(Math.abs(moved.x - before.x - (90 / scale) * 9525) <= tolerance, `moved right (${moved.x - before.x})`)
  assert.ok(Math.abs(moved.y - before.y + (60 / scale) * 9525) <= tolerance, `moved up (${moved.y - before.y})`)
  assert.equal(moved.w, before.w, 'moving keeps the size')

  // Holding Shift before pressing the mouse constrains a drag, but still toggles a click.
  const shifted = center(await box(a.page, textBox))
  await a.page.keyboard.down('Shift')
  await drag(a.page, shifted, { x: shifted.x + 45, y: shifted.y + 12 })
  await a.page.keyboard.up('Shift')
  const constrained = (await element(a.page, first.id, textBox)).xfrm
  assert.equal(constrained.y, moved.y)
  assert.ok(constrained.x > moved.x)
  await a.page.mouse.click(...Object.values(center(await box(a.page, textBox))))
  await a.page.waitForSelector('[data-text-layer] .ProseMirror:focus')
  await a.page.keyboard.press('Escape')

  // Resizing from a corner handle, then undoing it.
  const handle = await a.page.locator('[data-handle="se"]').boundingBox()
  assert.ok(handle, 'a selected element has resize handles')
  await drag(a.page, center(handle), { x: center(handle).x + 70, y: center(handle).y + 10 })
  const resized = (await element(a.page, first.id, textBox)).xfrm
  assert.ok(resized.w > moved.w + (50 / scale) * 9525, 'the corner handle makes it wider')
  await a.page.keyboard.press(`${mod}+z`)
  await until(a.page, ([s, e, w]) => window.__deck.deck().slides.find((slide) => slide.id === s).elements.find((item) => item.id === e).xfrm.w === w, [first.id, textBox, moved.w], 'undo restores the size')

  // A shape from the gallery, drawn on the slide.
  await a.page.getByRole('button', { name: 'Shape' }).click()
  await a.page.locator('[data-shape="ellipse"]').click()
  await drag(a.page, { x: host.x + host.width * 0.7, y: host.y + host.height * 0.6 }, { x: host.x + host.width * 0.85, y: host.y + host.height * 0.85 })
  const [ellipse] = await selection(a.page)
  const ellipseElement = await element(a.page, first.id, ellipse)
  assert.equal(ellipseElement.geometry?.name, 'ellipse', 'the drawn shape is an ellipse')
  assert.ok(ellipseElement.xfrm.w > 0 && ellipseElement.xfrm.h > 0)
  assert.equal(await a.page.locator('[data-selected-element]').count(), 1, 'the new shape is selected on the stage')

  // A new slide from the layout picker.
  const layouts = Object.values((await deck(a.page)).layouts)
  const titleOnly = layouts.find((layout) => layout.name === 'Title Only')
  const blank = layouts.find((layout) => layout.name === 'Blank')
  await a.page.getByRole('button', { name: 'New slide with layout' }).click()
  await a.page.locator(`[data-layout-picker] [data-layout-id="${titleOnly.id}"]`).click()
  await until(a.page, () => window.__deck.deck().slides.length === 2, null, 'a slide was added')
  const second = (await deck(a.page)).slides[1]
  assert.equal(second.layoutId, titleOnly.id)
  assert.equal(await a.page.locator('[data-slide-list="strip"] [role="option"][aria-current="true"]').getAttribute('data-slide-id'), second.id, 'the new slide is current')

  const slides = a.page.locator('[data-slide-list] [role=option]')
  const selectedSlides = a.page.locator('[data-slide-list] [aria-selected=true]')
  await slides.first().click({ modifiers: ['Shift'] })
  assert.equal(await selectedSlides.count(), 2)
  await slides.last().click()
  assert.equal(await selectedSlides.count(), 1, 'a click without dragging collapses the slide selection')

  // Speaker notes for it.
  await a.page.locator('[data-notes-pane]').click()
  await a.page.waitForSelector('[data-notes-pane] .ProseMirror:focus')
  await a.page.keyboard.type('Remember the demo')
  await until(a.page, (s) => window.__deck.text(s) === 'Remember the demo', second.id, 'notes are written to the slide')

  // Changing the slide's layout from the toolbar (nothing selected).
  await a.page.getByRole('button', { name: 'Layout', exact: true }).click()
  await a.page.locator(`[data-layout-picker] [data-layout-id="${blank.id}"]`).click()
  await until(a.page, ([s, l]) => window.__deck.deck().slides.find((slide) => slide.id === s).layoutId === l, [second.id, blank.id], 'the layout changed')
  assert.equal((await deck(a.page)).slides[1].elements.filter((item) => item.placeholder).length, 0, 'empty placeholders the layout lacks are removed')

  // The slide show: full screen, keys, blackout, and leaving it.
  await a.page.evaluate((transition) => window.__deck.controller.setTransition(transition), { type: 'push', durationMs: 300, options: { dir: 'l' } })
  await a.page.getByRole('button', { name: 'Slideshow', exact: true }).click()
  await a.page.waitForSelector('[data-slideshow]')
  assert.equal(await a.page.locator('[data-slideshow]').getAttribute('data-show-index'), '1', 'the show starts at the current slide')
  await a.page.keyboard.press('Home')
  await until(a.page, () => document.querySelector('[data-slideshow]')?.getAttribute('data-show-index') === '0', null, 'Home goes to the first slide')
  await a.page.keyboard.press('ArrowRight')
  await until(a.page, () => document.querySelector('[data-slideshow]')?.getAttribute('data-show-index') === '1', null, 'the right arrow advances')
  await a.page.keyboard.press('b')
  await a.page.waitForSelector('[data-show-blank="black"]')
  await a.page.keyboard.press('w')
  await a.page.waitForSelector('[data-show-blank="white"]')
  await a.page.keyboard.press('w')
  await until(a.page, () => !document.querySelector('[data-show-blank]'), null, 'W again shows the slide')
  await a.page.keyboard.press('1')
  await a.page.keyboard.press('Enter')
  await until(a.page, () => document.querySelector('[data-slideshow]')?.getAttribute('data-show-index') === '0', null, 'a number then Enter jumps to that slide')
  await a.page.keyboard.press('l')
  await a.page.mouse.move(400, 300)
  await a.page.waitForSelector('[data-laser]')
  await a.page.keyboard.press('Escape')
  await until(a.page, () => !document.querySelector('[data-slideshow]'), null, 'Escape ends the show')

  // Presenter controls live in a React portal. Their clicks must not advance the audience slide.
  await slides.first().click()
  await a.page.getByRole('button', { name: 'Slideshow options' }).click()
  const popup = a.page.waitForEvent('popup')
  await a.page.getByRole('menuitem', { name: 'Presenter view' }).click()
  const presenter = await popup
  await presenter.getByRole('button', { name: 'Pause timer' }).click()
  await presenter.getByRole('button', { name: 'Reset timer' }).click()
  assert.equal(await a.page.locator('[data-slideshow]').getAttribute('data-show-index'), '0')
  await presenter.getByRole('button', { name: 'Next', exact: true }).click()
  await presenter.locator('[data-presenter-notes]').filter({ hasText: 'Remember the demo' }).waitFor()
  await presenter.close()
  await until(a.page, () => document.querySelector('[data-slideshow]')?.getAttribute('data-show-index') === '1', null, 'closing the popup keeps the slide')
  await a.page.keyboard.press('Escape')
  await until(a.page, () => !document.querySelector('[data-slideshow]'), null, 'leaves the presenter show')

  // A second page on the same deck: it sees everything, and both edit together.
  const b = await open(`room=${room}&peer=b`)
  await until(b.page, () => window.__deck.deck().slides.length === 2, null, 'the second page has both slides')
  assert.equal(await text(b.page, first.id, title.id), 'Quarterly plan')
  await b.page.locator('[data-slide-list="strip"] [role="option"]').first().click()
  // Presence: page A's filmstrip shows page B on the first slide.
  await until(a.page, (s) => document.querySelector(`[data-slide-list="strip"] [data-slide-id="${s}"]`)?.getAttribute('aria-label')?.includes('Peer B'), first.id, 'the filmstrip shows where the other page is')
  await a.page.locator('[data-slide-list="strip"] [role="option"]').first().click()
  await b.page.mouse.click(...Object.values(center(await box(b.page, textBox))))
  await a.page.waitForSelector('[data-peer-outline]')
  assert.ok((await a.page.locator('[data-peer-outline]').textContent()).includes('Peer B'), 'the other page\'s selection is outlined with its name')

  // Typing in the title on page B shows on page A, while page A adds a shape.
  await b.page.mouse.dblclick(...Object.values(center(await box(b.page, title.id))))
  await b.page.waitForSelector('[data-text-layer] .ProseMirror:focus')
  await b.page.keyboard.press('End')
  await b.page.keyboard.type(' 2027')
  await a.page.evaluate(() => window.__deck.controller.insertShape('star5'))
  await b.page.keyboard.press('Escape')
  await until(a.page, ([s, e]) => window.__deck.text(s, e) === 'Quarterly plan 2027', [first.id, title.id], 'page A sees page B\'s typing')
  await until(b.page, (s) => window.__deck.deck().slides.find((slide) => slide.id === s).elements.some((item) => item.geometry?.name === 'star5'), first.id, 'page B sees page A\'s new shape')

  // A slide deleted on one page goes from the other.
  await b.page.evaluate((s) => { window.__deck.controller.goToSlide(s); window.__deck.controller.deleteSlides() }, second.id)
  await until(a.page, () => window.__deck.deck().slides.length === 1, null, 'the deletion reaches page A')
  assert.equal(await a.page.locator('[data-slide-list="strip"] [role="option"]').count(), 1)

  // Viewing only: no handles, no typing.
  const viewer = await open(`room=${room}&peer=c&readonly`)
  await until(viewer.page, () => window.__deck.deck().slides.length === 1, null, 'the viewer has the deck')
  await viewer.page.mouse.click(...Object.values(center(await box(viewer.page, title.id))))
  assert.equal(await viewer.page.locator('[data-handle]').count(), 0, 'viewers get no handles')
  await viewer.page.mouse.dblclick(...Object.values(center(await box(viewer.page, title.id))))
  assert.equal(await viewer.page.locator('[data-text-layer] .ProseMirror').count(), 0, 'viewers cannot type')

  // Narrow editors fold all commands into Menus without clipping the last menu or search.
  await a.page.setViewportSize({ width: 600, height: 720 })
  await a.page.getByRole('button', { name: 'Menus', exact: true }).waitFor()
  await a.page.setViewportSize({ width: 320, height: 667 })
  await a.page.waitForSelector('[data-slide-list="row"]')
  await until(a.page, () => {
    const slide = document.querySelector('[data-stage] [data-slide-host]').getBoundingClientRect()
    return slide.width > 200 && slide.left >= 0 && slide.right <= 320
  }, null, 'fit follows the side panel width')

  // The preview itself is the query container. Its children switch from a strip to a row.
  const preview = await context.newPage()
  await preview.goto(`${origin}tests/presentation-editor/index.html?preview`)
  const figure = preview.locator('[data-preview-current]')
  await figure.waitFor()
  for (const [width, height] of [[1360, 860], [375, 667], [320, 640]]) {
    await preview.setViewportSize({ width, height })
    await until(preview, ([w, h]) => {
      const slide = document.querySelector('[data-preview-current]').getBoundingClientRect()
      const list = document.querySelector('[data-presentation-preview] [role=listbox]').getBoundingClientRect()
      return slide.width > 200 && slide.right <= w && slide.bottom <= h && (w > 640 ? slide.left >= list.right : slide.top >= list.bottom)
    }, [width, height], `slide is fully visible at ${width}px`)
  }
  await preview.close()

  for (const { errors } of [a, b, viewer]) assert.deepEqual(errors, [], 'no page errors')
  console.log('presentation editor: all checks passed')
} finally {
  await browser?.close()
  await server?.close()
}

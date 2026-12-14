// Run from apps/web with: node tests/document-editor.browser.mjs
// Install the browser once with: npx playwright install chromium
// The editor runs in tests/document-editor/ without a server: tabs of one `room` sync over a
// BroadcastChannel, and images stay in memory.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { deflateSync } from 'node:zlib'
import { chromium } from 'playwright'
import { createServer } from 'vite'

const root = new URL('..', import.meta.url).pathname

/** A solid-colour PNG, for image uploads. */
function png(width, height, [r, g, b]) {
  const table = Array.from({ length: 256 }, (_, n) => {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    return c >>> 0
  })
  const crc = (bytes) => {
    let c = 0xffffffff
    for (const byte of bytes) c = table[(c ^ byte) & 0xff] ^ (c >>> 8)
    return (c ^ 0xffffffff) >>> 0
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
    const length = Buffer.alloc(4)
    length.writeUInt32BE(data.length)
    const sum = Buffer.alloc(4)
    sum.writeUInt32BE(crc(body))
    return Buffer.concat([length, body, sum])
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = 2
  const rows = Buffer.alloc((width * 3 + 1) * height)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) rows.set([r, g, b], y * (width * 3 + 1) + 1 + x * 3)
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

let server
let browser
let rooms = 0
try {
  server = await createServer({ root, logLevel: 'error', server: { host: '127.0.0.1', port: Number(process.env.PULPO_DOCUMENT_TEST_PORT ?? 0), strictPort: true, hmr: false } })
  await server.listen()
  const origin = server.resolvedUrls.local[0]
  browser = await chromium.launch()

  const open = async (query = '', { viewport = { width: 1400, height: 900 }, context = null } = {}) => {
    const page = await (context ?? browser).newPage({ viewport })
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()) })
    await page.goto(`${origin}tests/document-editor/index.html${query}`)
    const body = page.locator('.pulpo-document-body')
    if (!new URLSearchParams(query).has('preview')) await body.waitFor()
    const editor = (fn, arg) => page.evaluate(([source, value]) => new Function('editor', 'value', `return (${source})(editor, value)`)(window.pulpoEditor, value), [fn.toString(), arg])
    const text = () => editor((e) => e.state.doc.textContent)
    const pages = () => page.locator('.pulpo-doc-page').count()
    const menu = async (top, ...path) => {
      await page.getByRole('menubar').getByRole('menuitem', { name: top, exact: true }).click()
      for (const [index, id] of path.entries()) {
        const entry = page.locator(`[role=menuitem][data-menu-item="${id}"], [role=menuitemcheckbox][data-menu-item="${id}"], [role=menuitemradio][data-menu-item="${id}"]`).first()
        if (index < path.length - 1) await entry.hover()
        else await entry.click()
      }
    }
    return { page, errors, body, editor, text, pages, menu }
  }
  const room = (name) => `room=${name}-${++rooms}-${Date.now()}`
  const selectText = (editor, needle) => editor((e, word) => {
    let from = -1
    e.state.doc.descendants((node, pos) => {
      if (from < 0 && node.isText && node.text.includes(word)) from = pos + node.text.indexOf(word)
    })
    if (from < 0) throw new Error(`No "${word}" in the document`)
    e.commands.setTextSelection({ from, to: from + word.length })
    e.commands.focus()
  }, needle)

  // Typing, styles, and formatting.
  {
    const { page, errors, body, editor, text } = await open(`?seed&${room('typing')}`)
    await body.click()
    await page.keyboard.press('ControlOrMeta+Alt+1')
    await page.keyboard.type('Quarterly report')
    await page.keyboard.press('Enter')
    await page.keyboard.type('Revenue grew ')
    await page.keyboard.press('ControlOrMeta+b')
    await page.keyboard.type('strongly')
    await page.keyboard.press('ControlOrMeta+b')
    await page.keyboard.type(' this quarter.')
    const blocks = await editor((e) => e.state.doc.toJSON().content)
    assert.equal(blocks[0].attrs.styleId, 'Heading1', 'Mod+Alt+1 applies Heading 1')
    assert.equal(blocks[1].attrs.styleId ?? null, null, 'Enter after a heading continues in normal text')
    assert.ok(blocks[1].content.some((node) => node.text === 'strongly' && node.marks?.some((mark) => mark.type === 'bold')), 'Mod+B makes bold text')
    assert.equal(await text(), 'Quarterly reportRevenue grew strongly this quarter.')
    assert.equal(await page.locator('h1', { hasText: 'Quarterly report' }).count(), 1)

    // Toolbar italic and the style picker reflect the selection.
    await selectText(editor, 'Revenue')
    await page.getByRole('button', { name: /^Italic/ }).click()
    assert.ok(await editor((e) => e.isActive('italic')), 'the toolbar italic button formats the selection')
    assert.equal(await page.getByRole('button', { name: /^Italic/ }).getAttribute('aria-pressed'), 'true')
    await selectText(editor, 'Quarterly')
    await page.locator('[data-slot=select-trigger]').filter({ hasText: 'Heading 1' }).first().waitFor()

    // Undo returns to the plain text; redo re-applies.
    await selectText(editor, 'Revenue')
    await page.keyboard.press('ControlOrMeta+z')
    assert.equal(await editor((e) => { let italic = false; e.state.doc.descendants((n) => { if (n.marks?.some((m) => m.type.name === 'italic')) italic = true }); return italic }), false, 'undo removes the italic')
    await page.keyboard.press('ControlOrMeta+Shift+z')
    assert.equal(await editor((e) => { let italic = false; e.state.doc.descendants((n) => { if (n.marks?.some((m) => m.type.name === 'italic')) italic = true }); return italic }), true, 'redo restores it')
    assert.deepEqual(errors, [])
    await page.close()
  }

  // Pickers and menus must put the keyboard back in the document, even on a no-op choice.
  {
    const { page, body, errors, editor, menu } = await open(`?seed&dark&${room('picker-focus')}`)
    const focused = () => page.waitForFunction(() => document.activeElement?.classList.contains('pulpo-document-body'))
    await focused()
    for (const style of ['Title', 'Subtitle', 'Heading 1', 'Heading 2', 'Heading 3', 'Heading 4', 'Heading 5', 'Heading 6', 'Quote', 'Normal text']) {
      await page.getByRole('combobox', { name: 'Styles' }).click()
      await page.getByRole('option', { name: style, exact: true }).click()
      await focused()
      await page.keyboard.type(style)
      await page.keyboard.press('Enter')
    }
    assert.equal(await body.locator('h1,h2,h3,h4,h5,h6').count(), 6)
    assert.ok((await body.innerText()).includes('Normal text'))
    await menu('Format', 'align-indent', 'align-center')
    await focused()
    await page.keyboard.type('Sample')
    await selectText(editor, 'Sample')
    await page.getByRole('button', { name: 'Highlight color' }).click()
    await page.locator('[data-swatch][aria-label="Yellow"]').first().click()
    await focused()
    await menu('Format', 'text', 'subscript')
    await menu('Format', 'paragraph-styles', 'style-Quote', 'update-Quote')
    await focused()
    const quote = body.locator('[data-style-id="Quote"]').first()
    assert.equal(await quote.evaluate((node) => getComputedStyle(node).textAlign), 'center')
    assert.equal(await quote.evaluate((node) => getComputedStyle(node).backgroundColor), 'rgba(0, 0, 0, 0)')
    assert.equal(await body.locator('sub').textContent(), 'Sample')
    assert.equal(await body.locator('mark').textContent(), 'Sample')
    assert.deepEqual(errors, [])
    await page.close()
  }

  // Lists: autoformat, nesting, numbering, and checklists.
  {
    const { page, errors, body, editor, menu } = await open(`?seed&${room('lists')}`)
    await body.click()
    await page.keyboard.type('- First')
    await page.keyboard.press('Enter')
    await page.keyboard.press('Tab')
    await page.keyboard.type('Nested')
    await page.keyboard.press('Enter')
    await page.keyboard.press('Enter')
    await page.keyboard.press('Enter')
    await page.keyboard.type('1. One')
    await page.keyboard.press('Enter')
    await page.keyboard.type('Two')
    await page.keyboard.press('Enter')
    await page.keyboard.press('Enter')
    await page.keyboard.type('[] Task')
    const blocks = await editor((e) => e.state.doc.toJSON().content.map((block) => ({ text: block.content?.map((n) => n.text).join('') ?? '', ...block.attrs })))
    const find = (needle) => blocks.find((block) => block.text === needle)
    assert.ok(find('First').listId, '"- " starts a bulleted list')
    assert.equal(find('Nested').listLevel, 1, 'Tab nests the item')
    assert.equal(find('Nested').listId, find('First').listId)
    assert.ok(find('One').listId && find('One').listId !== find('First').listId, '"1. " starts a numbered list')
    assert.equal(find('Two').listId, find('One').listId)
    assert.ok(find('Task').listId, '"[] " starts a checklist')
    const markers = await page.locator('.pulpo-list-marker').allTextContents()
    assert.ok(markers.includes('1.') && markers.includes('2.'), `numbered markers render (${markers.join(' ')})`)
    await selectText(editor, 'Two')
    await menu('Format', 'lists', 'restart-numbering')
    await page.waitForFunction(() => [...document.querySelectorAll('.pulpo-list-marker')].filter((item) => item.textContent === '1.').length === 2)
    // A checklist box toggles on click.
    await page.locator('.pulpo-checkbox').last().click()
    assert.equal(await editor((e) => e.state.doc.lastChild.attrs.checked), true, 'clicking the box checks the item')
    assert.deepEqual(errors, [])
    await page.close()
  }

  // Pagination: pages, page breaks, tables split across pages, and pageless.
  {
    const { page, errors, body, editor, pages, menu } = await open(`?seed&${room('pages')}`)
    await body.click()
    assert.equal(await pages(), 1)
    await editor((e) => {
      const paragraphs = Array.from({ length: 70 }, (_, index) => ({ type: 'paragraph', content: [{ type: 'text', text: `Paragraph ${index + 1} of the long document.` }] }))
      e.commands.setContent({ type: 'doc', content: paragraphs })
    })
    await page.waitForFunction(() => document.querySelectorAll('.pulpo-doc-page').length >= 2)
    const before = await pages()
    assert.ok(before >= 2 && before <= 3, `70 short paragraphs fill two or three Letter pages (${before})`)
    // Every line of text sits on a page, never in a gap between pages.
    const outside = await page.evaluate(() => {
      const pageRects = [...document.querySelectorAll('.pulpo-doc-page')].map((element) => element.getBoundingClientRect())
      return [...document.querySelectorAll('.pulpo-document-body > p')].filter((paragraph) => {
        const range = document.createRange()
        range.selectNodeContents(paragraph)
        return [...range.getClientRects()].some((rect) => !pageRects.some((page) => rect.top >= page.top && rect.bottom <= page.bottom))
      }).length
    })
    assert.equal(outside, 0, 'no line straddles a page edge')

    // Mod+Enter starts a new page.
    await editor((e) => e.commands.focus('end'))
    await page.keyboard.press('ControlOrMeta+Enter')
    await page.keyboard.type('After the break')
    await page.waitForFunction((count) => document.querySelectorAll('.pulpo-doc-page').length === count + 1, before)
    const breakPage = await page.evaluate(() => {
      const paragraph = [...document.querySelectorAll('.pulpo-document-body p')].find((element) => element.textContent === 'After the break')
      const top = paragraph.getBoundingClientRect().top
      return [...document.querySelectorAll('.pulpo-doc-page')].findIndex((element) => { const rect = element.getBoundingClientRect(); return top >= rect.top && top < rect.bottom })
    })
    assert.equal(breakPage, before, 'text after a page break starts the next page')

    // A long table splits by row across pages.
    await editor((e) => {
      const rows = Array.from({ length: 60 }, (_, index) => ({
        type: 'tableRow',
        content: [0, 1, 2].map((column) => ({ type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: `R${index + 1}C${column + 1}` }] }] })),
      }))
      e.commands.setContent({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Table below' }] }, { type: 'table', content: rows }, { type: 'paragraph' }] })
    })
    await page.waitForFunction(() => document.querySelectorAll('.pulpo-doc-page').length >= 2)
    const split = await page.evaluate(() => {
      const pageRects = [...document.querySelectorAll('.pulpo-doc-page')].map((element) => element.getBoundingClientRect())
      const rows = [...document.querySelectorAll('.pulpo-document-body tr')].map((row) => row.getBoundingClientRect())
      const onPage = rows.map((rect) => pageRects.findIndex((page) => rect.top >= page.top && rect.bottom <= page.bottom))
      return { straddling: onPage.filter((index) => index < 0).length, pagesUsed: new Set(onPage).size }
    })
    assert.equal(split.straddling, 0, 'no table row straddles a page edge')
    assert.ok(split.pagesUsed >= 2, `the table continues on the next page (${split.pagesUsed})`)

    // Pageless: one continuous sheet.
    await menu('View', 'print-layout')
    await page.waitForFunction(() => document.querySelectorAll('.pulpo-doc-page').length === 0)
    assert.equal(await page.locator('.pulpo-doc-paper').count(), 1)
    await menu('View', 'print-layout')
    await page.waitForFunction(() => document.querySelectorAll('.pulpo-doc-page').length >= 2)
    assert.deepEqual(errors, [])
    await page.close()
  }

  // Headers, footers with page numbers, footnotes, and a table of contents.
  {
    const { page, errors, body, editor, menu } = await open(`?seed&${room('stories')}`)
    await editor((e) => e.commands.setContent({ type: 'doc', content: [
      { type: 'paragraph', attrs: { styleId: 'Heading1' }, content: [{ type: 'text', text: 'Introduction' }] },
      ...Array.from({ length: 50 }, (_, index) => ({ type: 'paragraph', content: [{ type: 'text', text: `Body line ${index + 1}.` }] })),
      { type: 'paragraph', attrs: { styleId: 'Heading1' }, content: [{ type: 'text', text: 'Results' }] },
      { type: 'paragraph', content: [{ type: 'text', text: 'The end.' }] },
    ] }))
    await body.click()
    await page.waitForFunction(() => document.querySelectorAll('.pulpo-doc-page').length === 2)
    await menu('Insert', 'headers', 'header')
    await page.getByRole('textbox', { name: 'Header, page 1' }).waitFor()
    await page.waitForFunction(() => document.activeElement?.closest('.pulpo-story'))
    await page.keyboard.type('Acme Corp')
    await page.keyboard.press('Escape')
    await menu('Insert', 'page-numbers', 'page-number-footer-right')
    // Every page shows the header and its own number.
    await page.waitForFunction(() => [...document.querySelectorAll('.pulpo-story')].filter((story) => story.textContent.includes('Acme Corp')).length === 2)
    await page.waitForFunction(() => [...document.querySelectorAll('.pulpo-story')].map((story) => story.textContent.trim()).filter((text) => /^\d+$/.test(text)).join(',') === '1,2')
    // A footnote: the reference in the text, its body at the bottom of the page.
    await selectText(editor, 'Introduction')
    await editor((e) => e.commands.setTextSelection(e.state.selection.to))
    await menu('Insert', 'footnote')
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Footnote 1')
    await page.keyboard.type('Source: annual report.')
    await page.keyboard.press('Escape')
    assert.equal(await page.locator('.pulpo-document-body .pulpo-note-ref').count(), 1)
    await page.locator('.pulpo-note', { hasText: 'Source: annual report.' }).waitFor()
    // Table of contents with page numbers.
    await editor((e) => e.commands.setTextSelection(1))
    await menu('Insert', 'toc')
    await page.getByRole('dialog').getByRole('button', { name: 'Insert' }).click()
    await page.waitForFunction(() => {
      const toc = document.querySelector('.pulpo-toc')
      return toc && /Introduction\s*1/.test(toc.textContent) && /Results\s*2/.test(toc.textContent)
    })
    // The browser print frame includes the same headers, numbers and footnotes.
    await page.evaluate(() => {
      const append = document.body.append.bind(document.body)
      document.body.append = (...nodes) => {
        append(...nodes)
        for (const node of nodes) if (node instanceof HTMLIFrameElement) {
          node.contentWindow.print = () => { node.dataset.printed = 'true' }
        }
      }
    })
    await menu('File', 'print')
    const frame = page.locator('iframe[data-printed]')
    await frame.waitFor({ state: 'attached' })
    const print = frame.contentFrame()
    assert.equal(await print.locator('.pulpo-story', { hasText: 'Acme Corp' }).count(), 2)
    assert.equal(await print.locator('.pulpo-note', { hasText: 'Source: annual report.' }).count(), 1)
    assert.equal(await print.locator('[contenteditable=true]').count(), 0)
    assert.deepEqual(errors, [])
    await page.close()
  }

  // Tables from the Insert menu.
  {
    const { page, errors, body, editor, menu } = await open(`?seed&${room('table')}`)
    await body.click()
    await menu('Insert', 'table')
    const grid = page.getByRole('grid', { name: 'Table size' })
    await grid.getByRole('button', { name: '1 × 1', exact: true }).focus()
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('ArrowDown')
    assert.equal(await grid.getByRole('gridcell', { selected: true }).count(), 6)
    await page.keyboard.press('Enter')
    await page.waitForFunction(() => document.activeElement?.classList.contains('pulpo-document-body'))
    await page.keyboard.type('Name')
    await page.keyboard.press('Tab')
    await page.keyboard.type('Role')
    const table = await editor((e) => e.state.doc.toJSON().content.find((block) => block.type === 'table'))
    assert.equal(table.content.length, 2, 'two rows')
    assert.equal(table.content[0].content.length, 3, 'three columns')
    assert.equal(await page.locator('.pulpo-document-body td').first().textContent(), 'Name')
    assert.equal(await page.locator('.pulpo-document-body td').nth(1).textContent(), 'Role', 'Tab moves to the next cell')
    const cells = body.locator('td')
    const tableAction = (id) => menu('Format', 'table-format', id)
    for (const [action, count] of [['row-above', 9], ['column-right', 12], ['delete-row', 8], ['delete-column', 6]]) {
      await tableAction(action)
      assert.equal(await cells.count(), count)
    }
    const left = await cells.first().boundingBox()
    const right = await cells.nth(1).boundingBox()
    await page.mouse.move(left.x + 10, left.y + 12)
    await page.mouse.down()
    await page.mouse.move(right.x + 24, right.y + 12, { steps: 8 })
    await page.mouse.up()
    await tableAction('merge-cells')
    assert.equal(await cells.count(), 5)
    await tableAction('split-cell')
    assert.equal(await cells.count(), 6)
    await cells.first().click()
    await tableAction('table-properties')
    const dialog = page.getByRole('dialog')
    await dialog.getByLabel('Cell borders').selectOption('dashed')
    await dialog.getByLabel('Border width').selectOption('3')
    for (const [label, color] of [['Border color', 'Red'], ['Cell background color', 'Yellow']]) {
      await dialog.getByRole('button', { name: label }).click()
      await page.locator(`[data-swatch][aria-label="${color}"]`).first().click()
    }
    await dialog.getByRole('button', { name: 'OK' }).click()
    const style = await cells.first().evaluate((cell) => [cell.style.borderTopStyle, cell.style.borderTopWidth, cell.style.borderTopColor, cell.style.backgroundColor])
    assert.deepEqual(style, ['dashed', '3pt', 'rgb(255, 0, 0)', 'rgb(255, 255, 0)'])
    assert.equal(await cells.nth(1).getAttribute('data-borders'), null)
    assert.deepEqual(errors, [])
    await page.close()
  }

  // Images: upload with the picker and by pasting, then resize from the options dialog.
  {
    const { page, errors, body, editor, menu } = await open(`?seed&${room('images')}`)
    await body.click()
    await page.keyboard.type('Figure:')
    const chooser = page.waitForEvent('filechooser')
    await menu('Insert', 'image')
    await (await chooser).setFiles({ name: 'red.png', mimeType: 'image/png', buffer: png(80, 40, [220, 30, 30]) })
    const image = page.locator('.pulpo-document-body img:not(.ProseMirror-separator)').first()
    await image.waitFor()
    await page.waitForFunction(() => { const img = document.querySelector('.pulpo-document-body img:not(.ProseMirror-separator)'); return img?.complete && img.naturalWidth === 80 })
    const attrs = await editor((e) => { let found = null; e.state.doc.descendants((node) => { if (node.type.name === 'image') found = node.attrs }); return found })
    assert.match(attrs.asset, /^[0-9a-f]{64}$/, 'the image refers to its asset by SHA-256')
    assert.equal(attrs.width, 80, 'the image keeps its natural size in CSS pixels')

    // Paste a second image from the clipboard.
    await editor((e) => e.commands.focus('end'))
    await page.evaluate(async (bytes) => {
      const file = new File([new Uint8Array(bytes)], 'blue.png', { type: 'image/png' })
      const data = new DataTransfer()
      data.items.add(file)
      document.querySelector('.pulpo-document-body').dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
    }, [...png(20, 20, [30, 30, 220])])
    await page.waitForFunction(() => document.querySelectorAll('.pulpo-document-body img:not(.ProseMirror-separator)').length === 2)

    // Alt text and size through Format › Image › Image options.
    await editor((e) => { let pos = -1; e.state.doc.descendants((node, at) => { if (pos < 0 && node.type.name === 'image') pos = at }); e.commands.setNodeSelection(pos) })
    await editor((e) => {
      const pos = e.state.selection.from
      e.commands.updateAttributes('image', {
        width: 80.25, height: 40.125, wrap: 'tight', anchor: { horizontal: { relativeTo: 'page', align: 'right' } },
      })
      e.commands.setNodeSelection(pos)
    })
    await menu('Format', 'image-format', 'alt-text')
    const dialog = page.getByRole('dialog')
    await dialog.waitFor()
    await dialog.getByLabel('Alt text').fill('A red rectangle')
    await dialog.getByRole('button', { name: 'OK' }).click()
    await dialog.waitFor({ state: 'detached' })
    assert.equal(await image.getAttribute('alt'), 'A red rectangle')
    const original = await editor((e) => e.state.selection.node.attrs)
    assert.deepEqual([original.width, original.height, original.wrap, original.anchor.horizontal.relativeTo], [80.25, 40.125, 'tight', 'page'])
    await menu('Format', 'image-format', 'image-options')
    await dialog.getByLabel('Width').fill('160')
    await dialog.getByRole('button', { name: 'OK' }).click()
    const resized = await editor((e) => { let found = null; e.state.doc.descendants((node) => { if (!found && node.type.name === 'image') found = node.attrs }); return found })
    assert.deepEqual([resized.width, resized.height], [160, 80], 'resizing keeps the aspect ratio')

    // A multi-file drop inserts the images at the pointer, in the original order.
    await body.evaluate((element, files) => {
      const dataTransfer = new DataTransfer()
      files.forEach((bytes, i) => dataTransfer.items.add(new File([new Uint8Array(bytes)], i + '.png', { type: 'image/png' })))
      const first = element.querySelector('p').getBoundingClientRect()
      element.dispatchEvent(new DragEvent('drop', {
        bubbles: true, cancelable: true, dataTransfer, clientX: first.left + 4, clientY: first.top + 4,
      }))
    }, [[...png(30, 15, [0, 180, 0])], [...png(45, 15, [255, 200, 0])]])
    await page.waitForFunction(() => document.querySelectorAll('.pulpo-document-body .pulpo-image img').length === 4)
    const widths = await editor((e) => {
      const result = []
      e.state.doc.descendants((node) => { if (node.type.name === 'image') result.push(node.attrs.width) })
      return result
    })
    assert.deepEqual(widths, [30, 45, 160, 20])
    assert.deepEqual(errors, [])
    await page.close()
  }

  // Real asset client with intercepted reserve, PUT, confirm and authenticated fetch.
  {
    const { page, body, errors, menu } = await open(`?seed&serverAssets&${room('asset-api')}`)
    const requests = []
    const bytes = png(44, 22, [110, 130, 200])
    let finish
    const pending = new Promise((resolve) => { finish = resolve })
    await page.route('**/api/files/fixture/assets**', async (route) => {
      const request = route.request()
      requests.push(request.method())
      if (request.method() === 'PUT') {
        assert.deepEqual(request.postDataBuffer(), bytes)
        await pending
        await route.fulfill({ status: 204 })
      } else if (request.url().endsWith('/confirm')) {
        await route.fulfill({ json: {} })
      } else if (request.method() === 'GET') {
        await route.fulfill({ body: bytes, contentType: 'image/png' })
      } else {
        assert.equal(request.postDataJSON().width, 44)
        await route.fulfill({ json: { uploadUrl: '/api/files/fixture/assets/upload', uploadHeaders: {} } })
      }
    })
    await body.click()
    const chooser = page.waitForEvent('filechooser')
    await menu('Insert', 'image')
    await (await chooser).setFiles({ name: 'client.png', mimeType: 'image/png', buffer: bytes })
    await page.locator('.pulpo-image.is-uploading').waitFor()
    finish()
    await page.locator('.pulpo-image.is-uploading').waitFor({ state: 'detached' })
    assert.deepEqual(requests, ['POST', 'PUT', 'POST'])
    // A second load from a different session fetches once and reads from IndexedDB thereafter.
    const reads = await page.evaluate(async () => {
      const { ServerDocumentAssets } = await import('/src/features/office/document/assets.ts')
      const { getCachedAttachment } = await import('/src/lib/local-first/attachment-cache.ts')
      const hash = 'a'.repeat(64)
      const first = new ServerDocumentAssets('fixture', 'other')
      const same = first.url(hash) === first.url(hash)
      await first.url(hash)
      first.dispose()
      await getCachedAttachment('other', 'document:other:fixture:' + hash)
      const second = new ServerDocumentAssets('fixture', 'other')
      const url = await second.url(hash)
      const type = (await fetch(url)).headers.get('content-type')
      second.dispose()
      return { same, type }
    })
    assert.deepEqual(reads, { same: true, type: 'image/png' })
    assert.deepEqual(requests, ['POST', 'PUT', 'POST', 'GET'])
    assert.deepEqual(errors, [])
    await page.close()
  }

  // Comments: add with Mod+Alt+M, reply, resolve, re-open from the panel, delete.
  {
    const { page, errors, body, editor } = await open(`?seed&${room('comments')}`)
    await body.click()
    await page.keyboard.type('The quick brown fox jumps over the lazy dog.')
    await selectText(editor, 'brown')
    await page.keyboard.press('ControlOrMeta+Alt+m')
    const composer = page.getByRole('textbox', { name: 'Add a comment' })
    await composer.fill('Is it really brown?')
    await composer.press('ControlOrMeta+Enter')
    const card = page.locator('.pulpo-review-margin').getByText('Is it really brown?')
    await card.waitFor()
    assert.equal(await page.locator('.pulpo-document-body [data-comment-id]').textContent(), 'brown', 'the comment is anchored to the selection')
    // The card lines up with its text.
    const offset = await page.evaluate(() => {
      const anchor = document.querySelector('.pulpo-document-body [data-comment-id]').getBoundingClientRect()
      const cardTop = [...document.querySelectorAll('.pulpo-review-margin > div')].find((element) => element.textContent.includes('Is it really brown?')).getBoundingClientRect().top
      return Math.abs(anchor.top - cardTop)
    })
    assert.ok(offset < 24, `the card sits level with its text (${offset}px)`)

    await page.locator('.pulpo-review-margin').getByText('Is it really brown?').click()
    const reply = page.getByRole('textbox', { name: 'Reply' })
    await reply.fill('Yes, quite brown.')
    await reply.press('ControlOrMeta+Enter')
    await page.locator('.pulpo-review-margin').getByText('Yes, quite brown.').waitFor()
    const comments = Object.entries(await page.evaluate(() => window.pulpoDocument.doc.getMap('docComments').toJSON()))
    assert.equal(comments.length, 2, 'a thread and its reply')
    const [threadId] = comments.find(([, comment]) => !comment.parentId)
    assert.equal(comments.find(([, comment]) => comment.parentId)[1].parentId, threadId, 'the reply joins the thread')

    await page.getByRole('button', { name: 'Mark as resolved and hide' }).click()
    await page.locator('.pulpo-review-margin').getByText('Is it really brown?').waitFor({ state: 'detached' })
    // The comments panel lists it under Resolved, where it can be re-opened.
    await page.getByRole('button', { name: /^Comments/ }).first().click()
    await page.getByRole('tab', { name: 'Resolved' }).click()
    await page.getByRole('button', { name: 'Re-open' }).click()
    await page.getByRole('tab', { name: 'Open' }).click()
    await page.getByRole('complementary').getByText('Is it really brown?').first().waitFor()
    // Delete the thread from its menu.
    await page.getByRole('button', { name: 'More comment actions' }).first().click()
    await page.getByRole('menuitem', { name: 'Delete thread' }).click()
    await page.waitForFunction(() => window.pulpoDocument.doc.getMap('docComments').size === 0 && !document.querySelector('.pulpo-document-body [data-comment-id]'))
    assert.deepEqual(errors, [])
    await page.close()
  }

  // Suggesting: insertions and deletions become suggestions, accepted or rejected one at a time or all at once.
  {
    const { page, errors, body, editor, text } = await open(`?seed&${room('suggest')}&user=Bob`)
    await editor((e) => e.commands.setContent({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Keep this. Remove this.' }] }] }))
    await page.getByRole('button', { name: 'Mode, Editing' }).click()
    await page.getByRole('menuitemradio', { name: /Suggesting/ }).click()
    await body.click()
    await editor((e) => e.commands.focus('end'))
    await page.keyboard.type(' Added text.')
    await selectText(editor, 'Keep ')
    await page.keyboard.press('Backspace')
    const kinds = await editor((e) => { const found = new Set(); e.state.doc.descendants((node) => { for (const mark of node.marks) if (mark.type.name.startsWith('suggestion')) found.add(`${mark.type.name}:${mark.attrs.author}`) }); return [...found].sort() })
    assert.deepEqual(kinds, ['suggestionDelete:Bob', 'suggestionInsert:Bob'], 'typing and deleting are suggested, with the author')
    assert.equal(await text(), 'Keep this. Remove this. Added text.', 'suggested deletions stay in the text until accepted')
    await page.getByText(/Suggestion \d of 2/).waitFor()
    await page.locator('.pulpo-review-margin').getByText('Bob').first().waitFor()

    // Accept the insertion from its card, reject the deletion.
    await page.getByRole('button', { name: 'Accept suggestion' }).last().click()
    await page.waitForFunction(() => document.querySelectorAll('.pulpo-review-margin [aria-label="Accept suggestion"]').length === 1)
    await page.getByRole('button', { name: 'Reject suggestion' }).first().click()
    await page.waitForFunction(() => !document.querySelector('.pulpo-document-body [data-suggestion-id]'))
    assert.equal(await text(), 'Keep this. Remove this. Added text.', 'accepting keeps the insertion, rejecting keeps the deleted text')

    // Reject all.
    await editor((e) => e.commands.focus('end'))
    await page.waitForFunction(() => document.activeElement?.classList.contains('pulpo-document-body'))
    await page.keyboard.type(' More.')
    await page.getByRole('button', { name: 'Reject all' }).click()
    await page.waitForFunction(() => !document.querySelector('.pulpo-document-body [data-suggestion-id]'))
    assert.equal(await text(), 'Keep this. Remove this. Added text.')
    assert.deepEqual(errors, [])
    await page.close()
  }

  // Unsupported drawing previews show their label. A stale URL must never load after disposal.
  {
    const { page, errors, body, editor } = await open(`?seed&${room('drawing')}`)
    await editor((e) => {
      const preview = 'a'.repeat(64)
      window.pulpoDocument.assets.add(preview, new Blob(['unsupported'], { type: 'image/x-emf' }))
      e.commands.setContent({ type: 'doc', content: [{ type: 'paragraph', content: [
        { type: 'preservedInline', attrs: { label: 'Embedded chart', preview } },
      ] }] })
    })
    await body.locator('.pulpo-preserved', { hasText: 'Embedded chart' }).waitFor()
    assert.equal(await body.locator('.pulpo-preserved img').count(), 0)
    const stale = await editor(async (e) => {
      const content = e.getJSON()
      e.commands.clearContent()
      e.commands.setContent(content)
      const image = e.view.dom.querySelector('.pulpo-preserved img')
      e.commands.clearContent()
      await new Promise((resolve) => requestAnimationFrame(resolve))
      return image.hasAttribute('src')
    })
    assert.equal(stale, false)
    assert.deepEqual(errors, [])
    await page.close()
  }

  // Find and replace, with match case, whole words, and regular expressions.
  {
    const { page, errors, body, editor, text } = await open(`?seed&${room('find')}`)
    await editor((e) => e.commands.setContent({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Cat cat category. The cat sat.' }] }] }))
    await body.click()
    await page.keyboard.press('ControlOrMeta+Shift+h')
    const find = page.getByRole('textbox', { name: 'Find in document' })
    await find.waitFor()
    await find.fill('cat')
    await page.getByText('1 of 4').waitFor()
    assert.equal(await page.locator('.pulpo-find-match').count(), 4)
    await page.getByRole('checkbox', { name: 'Match case' }).check()
    await page.getByText('1 of 3').waitFor()
    await page.getByRole('checkbox', { name: 'Whole words' }).check()
    await page.getByText('1 of 2').waitFor()
    await page.getByRole('textbox', { name: 'Replace with' }).fill('dog')
    await page.getByRole('button', { name: 'Replace all' }).click()
    assert.equal(await text(), 'Cat dog category. The dog sat.')
    await page.getByRole('checkbox', { name: 'Whole words' }).uncheck()
    await page.getByRole('checkbox', { name: 'Regular expressions' }).check()
    await find.fill('[Cc]at\\w*')
    await page.getByText('1 of 2').waitFor()
    await page.getByRole('textbox', { name: 'Replace with' }).fill('X')
    await page.getByRole('button', { name: 'Replace', exact: true }).click()
    assert.equal(await text(), 'X dog category. The dog sat.', 'replace changes only the current match')
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => document.activeElement?.classList.contains('pulpo-document-body'))
    await page.keyboard.press('ControlOrMeta+f')
    await find.waitFor()
    assert.equal(await page.getByRole('textbox', { name: 'Replace with' }).count(), 0)
    assert.equal(await page.getByText(/Replaced .*matches/).count(), 0)
    assert.equal(await find.inputValue(), 'category')
    await page.keyboard.type('dog')
    assert.equal(await find.inputValue(), 'dog', 'typing replaces the prefilled selection')
    await page.keyboard.press('Escape')
    await find.waitFor({ state: 'detached' })
    assert.deepEqual(errors, [])
    await page.close()
  }

  // Two tabs: edits and comments sync, and each sees the other's named caret.
  {
    const name = room('collab')
    const context = await browser.newContext({ viewport: { width: 1400, height: 900 } })
    const alice = await open(`?seed&${name}&user=Alice`, { context })
    const bob = await open(`?${name}&user=Bob`, { context })
    await alice.body.click()
    await alice.page.keyboard.type('Hello from Alice.')
    await bob.page.waitForFunction(() => window.pulpoEditor?.state.doc.textContent === 'Hello from Alice.')
    // Tabs in the background get no animation frames (TipTap focuses in one): bring Bob's forward.
    await bob.page.bringToFront()
    await bob.body.click()
    await bob.page.keyboard.press('ControlOrMeta+ArrowDown')
    await bob.page.keyboard.type(' And Bob.')
    await alice.page.waitForFunction(() => window.pulpoEditor.state.doc.textContent === 'Hello from Alice. And Bob.')
    await alice.page.locator('.collaboration-carets__label', { hasText: 'Bob' }).waitFor()
    await bob.page.locator('.collaboration-carets__label', { hasText: 'Alice' }).waitFor()
    // Bob's selection shows in Alice's tab.
    await selectText(bob.editor, 'Alice')
    await alice.page.locator('.ProseMirror-yjs-selection').first().waitFor()
    // A comment from Alice appears for Bob.
    await alice.page.bringToFront()
    await selectText(alice.editor, 'Hello')
    await alice.page.keyboard.press('ControlOrMeta+Alt+m')
    await alice.page.getByRole('textbox', { name: 'Add a comment' }).fill('Synced comment')
    await alice.page.getByRole('textbox', { name: 'Add a comment' }).press('ControlOrMeta+Enter')
    await bob.page.locator('.pulpo-review-margin').getByText('Synced comment').waitFor()
    assert.deepEqual([...alice.errors, ...bob.errors], [])
    await context.close()
  }

  // Viewing mode is read-only; the side panel and dark mode keep a white page.
  {
    const { page, errors, body, editor } = await open(`?seed&${room('viewing')}&mode=viewing`)
    assert.equal(await body.getAttribute('contenteditable'), 'false')
    assert.equal(await page.getByRole('button', { name: /^Bold/ }).isDisabled(), true, 'formatting is off while viewing')
    await body.click()
    await page.keyboard.type('nope')
    assert.equal(await editor((e) => e.state.doc.textContent), '')
    assert.deepEqual(errors, [])
    await page.close()
  }
  {
    const { page, errors, body } = await open(`?seed&${room('panel')}&panel&width=320&dark`, { viewport: { width: 320, height: 700 } })
    await body.click()
    await page.keyboard.type('Narrow and dark.')
    const layout = await page.evaluate(() => {
      const scroller = document.querySelector('.pulpo-doc-scroller')
      const paper = getComputedStyle(document.querySelector('.pulpo-doc-paper')).backgroundColor
      return { overflow: scroller.scrollWidth - scroller.clientWidth, paper, pageWidth: document.documentElement.scrollWidth }
    })
    assert.ok(layout.overflow <= 1, `no sideways scrolling at 320px (${layout.overflow})`)
    assert.equal(layout.paper, 'rgb(255, 255, 255)', 'the paper stays white in dark mode')
    assert.ok(layout.pageWidth <= 320)
    // The toolbar folds into a second row with the same font and colour pickers.
    await page.getByRole('button', { name: 'More formatting' }).click()
    const more = page.getByRole('toolbar', { name: 'More formatting' })
    await more.getByRole('button', { name: 'Font', exact: true }).waitFor()
    await more.getByRole('button', { name: 'Text color' }).waitFor()
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => document.activeElement?.classList.contains('pulpo-document-body'))
    await page.keyboard.press('ControlOrMeta+Shift+h')
    const search = page.getByRole('search')
    await search.waitFor()
    assert.ok(await search.evaluate((el) => el.scrollWidth <= el.clientWidth))
    await page.keyboard.press('Escape')
    assert.deepEqual(errors, [])
    await page.close()
  }

  // Toolbar breakpoints and page setup changes that only affect horizontal geometry.
  {
    const { page, errors, body, menu } = await open(`?seed&${room('width')}`)
    for (const width of [320, 384, 650, 800, 960, 1080, 1340]) {
      await page.setViewportSize({ width, height: 780 })
      await page.waitForFunction((expected) => {
        const toolbar = document.querySelector('[role=toolbar]')
        return toolbar.clientWidth === expected - 16 && toolbar.scrollWidth === toolbar.clientWidth
      }, width)
    }
    const left = page.getByRole('slider', { name: 'Left margin' })
    await left.press('ArrowRight')
    await page.waitForFunction(() => parseFloat(document.querySelector('.pulpo-document-body').style.paddingLeft) > 96)
    await menu('File', 'page-setup')
    const leftField = page.getByRole('dialog').getByLabel('Left', { exact: true })
    await leftField.fill('100')
    await page.getByRole('dialog').getByRole('alert').waitFor()
    assert.ok(await page.getByRole('dialog').getByRole('button', { name: 'OK' }).isDisabled())
    await leftField.fill('0.5')
    await page.getByRole('dialog').getByRole('button', { name: 'OK' }).click()
    await page.waitForFunction(() => parseFloat(document.querySelector('.pulpo-document-body').style.paddingLeft) < 96)
    await body.click()
    await menu('Insert', 'equation')
    await page.getByLabel('TeX', { exact: true }).fill('x^2')
    await page.getByRole('dialog').getByRole('button', { name: 'Insert', exact: true }).click()
    await body.locator('.katex').first().waitFor()
    await page.getByRole('button', { name: 'Mode, Editing' }).click()
    await page.getByRole('menuitemradio', { name: /Viewing/ }).click()
    await body.locator('.pulpo-math').dblclick()
    assert.equal(await page.getByRole('dialog').count(), 0)
    assert.deepEqual(errors, [])
    await page.close()
  }

  // Keyboard shortcuts help.
  {
    const { page, errors, body } = await open(`?seed&${room('help')}`)
    await body.click()
    await page.keyboard.press('ControlOrMeta+Slash')
    const dialog = page.getByRole('dialog', { name: 'Keyboard shortcuts' })
    await dialog.waitFor()
    assert.ok(await dialog.getByText('Bold').count() > 0)
    await page.keyboard.press('Escape')
    assert.deepEqual(errors, [])
    await page.close()
  }

  // The read-only preview of a .docx, exported from an edited document.
  {
    const source = await open(`?seed&${room('preview')}`)
    await source.editor((e) => e.commands.setContent({
      type: 'doc',
      content: [
        { type: 'paragraph', attrs: { styleId: 'Heading1' }, content: [{ type: 'text', text: 'Preview title' }] },
        ...Array.from({ length: 60 }, (_, index) => ({ type: 'paragraph', content: [{ type: 'text', text: `Line ${index + 1} of the preview.` }] })),
      ],
    }))
    const model = await source.page.evaluate(() => window.pulpoDocument.model())
    const { exportDocx } = await import('@pulpo/office/document/docx')
    const bytes = [...(await exportDocx(model, { readAsset: () => null })).bytes]
    await source.page.close()
    const preview = await open(`?preview&${room('preview')}`)
    await preview.page.waitForFunction(() => typeof window.showPreview === 'function')
    await preview.page.setViewportSize({ width: 320, height: 700 })
    await preview.page.evaluate((file) => {
      localStorage.setItem('pulpo:document-view', JSON.stringify({ printLayout: false }))
      window.showPreview(file)
    }, bytes)
    await preview.page.locator('[data-document-preview] .pulpo-document-body').waitFor()
    await preview.page.locator('h1', { hasText: 'Preview title' }).waitFor()
    await preview.page.waitForFunction(() => document.querySelectorAll('.pulpo-doc-page').length >= 2)
    assert.equal(await preview.page.locator('.pulpo-document-body').getAttribute('contenteditable'), 'false')
    await preview.page.waitForFunction(() => document.querySelector('.pulpo-doc-page').getBoundingClientRect().width <= 320)
    assert.deepEqual(preview.errors, [])
    // Starting a preview with a table taller than a page must converge without a user edit.
    await preview.page.setViewportSize({ width: 1200, height: 700 })
    const tables = await readFile(new URL('../../../packages/office/test-fixtures/docx/03-tables.docx', import.meta.url))
    await preview.page.evaluate((file) => window.showPreview(file), [...tables])
    await preview.page.waitForFunction(() => document.querySelectorAll('.pulpo-doc-page').length > 1 && document.querySelectorAll('.pulpo-document-body tr').length > 40)
    assert.ok(await preview.pages() < 10, 'the table splits over a bounded number of pages')
    assert.equal(await preview.page.locator('.pulpo-table-merged > table').first().evaluate((table) => getComputedStyle(table).display), 'table')
    const pictures = await readFile(new URL('../../../packages/office/test-fixtures/docx/04-images.docx', import.meta.url))
    await preview.page.evaluate((file) => window.showPreview(file), [...pictures])
    await preview.page.waitForFunction(() => {
      const images = [...document.querySelectorAll('.pulpo-image img')]
      return images.length === 4 && images.every((image) => image.naturalWidth > 0 && image.src.startsWith('blob:'))
    })
    assert.deepEqual(preview.errors, [])
    await preview.page.close()

    const broken = await open(`?preview&${room('preview-broken')}`)
    await broken.page.waitForFunction(() => typeof window.showPreview === 'function')
    await broken.page.evaluate(() => window.showPreview([80, 75, 3, 4, 1, 2, 3]))
    await broken.page.locator('[data-preview-unsupported="unavailable"]').waitFor()
    await broken.page.close()
  }

  console.log('document editor: all checks passed')
} finally {
  await browser?.close()
  await server?.close()
}

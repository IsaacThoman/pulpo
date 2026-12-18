// Run with: npm run test:office-chrome -w @pulpo/web
// Install the browser once with: npx playwright install chromium
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { createServer } from 'vite'

const root = new URL('..', import.meta.url).pathname
let server
let browser
try {
  server = await createServer({ root, logLevel: 'error', server: { host: '127.0.0.1', port: 0 } })
  await server.listen()
  const origin = server.resolvedUrls.local[0]
  browser = await chromium.launch()

  const open = async (query = '', viewport = { width: 1280, height: 800 }) => {
    const page = await browser.newPage({ viewport })
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.goto(`${origin}tests/office-chrome/index.html${query}`)
    await page.getByRole('button', { name: 'Search the menus' }).waitFor()
    const state = async () => JSON.parse(await page.getByTestId('state').textContent())
    return { page, errors, state }
  }

  // Wide: a menu bar driven like a desktop one.
  {
    const { page, errors, state } = await open()
    const bar = page.getByRole('menubar', { name: 'Menu bar' })
    await bar.waitFor()
    assert.equal(await page.getByRole('button', { name: 'Menus', exact: true }).isVisible(), false, 'the folded menu is hidden when there is room')
    const file = bar.getByRole('menuitem', { name: 'File' })
    await file.focus()
    await page.keyboard.press('ArrowRight')
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Edit')
    await page.keyboard.press('Enter')
    await page.getByRole('menuitem', { name: /Undo/ }).waitFor()
    // Arrows move to the neighbouring menus while one is open.
    await page.keyboard.press('ArrowRight')
    await page.getByRole('menuitemcheckbox', { name: 'Show ruler' }).waitFor()
    assert.equal(await page.getByRole('menuitem', { name: /Undo/ }).count(), 0)
    await page.keyboard.press('Escape')
    // Pointing at another trigger while a menu is open switches to it.
    await file.click()
    await page.getByRole('menuitem', { name: 'Rename' }).waitFor()
    await bar.getByRole('menuitem', { name: 'Insert' }).hover()
    await page.getByRole('menuitem', { name: 'Table' }).click()
    assert.deepEqual((await state()).log, ['table'])

    // Alt+/ (Option+/) opens the menu search from inside the editor.
    await page.getByLabel('Body').click()
    await page.keyboard.press('Alt+Slash')
    const search = page.getByRole('combobox', { name: 'Search the menus' })
    await search.waitFor()
    await search.fill('strong')
    await page.getByRole('option', { name: /Bold/ }).waitFor()
    await search.press('Enter')
    assert.deepEqual((await state()).log, ['table', 'bold'])
    assert.equal(await search.count(), 0, 'the search closes after running a command')
    await page.getByRole('button', { name: 'Search the menus' }).click()
    await search.fill('pdf')
    assert.match(await page.getByRole('option').first().textContent(), /PDF document.*File › Download/)
    await page.getByRole('option').first().click()
    assert.deepEqual((await state()).log, ['table', 'bold', 'download-pdf'])

    // Toolbar controls.
    const bold = page.getByRole('button', { name: 'Bold' })
    await bold.click()
    assert.equal(await bold.getAttribute('aria-pressed'), 'true')
    assert.equal((await state()).bold, true)
    assert.equal(await page.getByRole('button', { name: 'Italic' }).isDisabled(), true)

    await page.getByRole('button', { name: 'Text color' }).click()
    await page.getByRole('button', { name: 'Red', exact: true }).click()
    assert.equal((await state()).color, '#FF0000')
    await page.getByRole('button', { name: 'Text color' }).click()
    // Arrow keys move through the swatch grid.
    await page.getByRole('button', { name: 'Black', exact: true }).first().focus()
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    assert.equal((await state()).color, '#CCCCCC', 'the first tint below black')
    await page.getByRole('button', { name: 'Text color' }).click()
    await page.getByLabel('Hex color').fill('1a73e8')
    await page.getByRole('button', { name: 'Apply' }).click()
    assert.equal((await state()).color, '#1A73E8')
    await page.getByRole('button', { name: 'Highlight color' }).click()
    // The custom colour is remembered for every picker.
    await page.getByRole('button', { name: '#1A73E8', exact: true }).waitFor()
    await page.getByRole('button', { name: 'None' }).click()
    assert.equal((await state()).highlight, null)

    await page.getByRole('button', { name: 'Font', exact: true }).click()
    await page.getByRole('combobox', { name: 'Search fonts' }).fill('times')
    const times = page.getByRole('option', { name: 'Times New Roman' })
    assert.match(await times.getByText('Times New Roman').evaluate((element) => getComputedStyle(element).fontFamily), /Times New Roman/, 'each font shows in its own face')
    await page.keyboard.press('Enter')
    assert.equal((await state()).font, 'Times New Roman')
    await page.getByRole('button', { name: 'Increase font size' }).click()
    assert.equal((await state()).size, 12)
    await page.getByLabel('Font size', { exact: true }).fill('15')
    await page.keyboard.press('Enter')
    assert.equal((await state()).size, 15)
    await page.getByLabel('Font size', { exact: true }).click()
    await page.getByRole('listbox', { name: 'Font sizes' }).getByRole('option', { name: '24', exact: true }).click()
    assert.equal((await state()).size, 24)

    await page.getByRole('button', { name: /^Zoom/ }).click()
    await page.getByRole('menuitemradio', { name: 'Fit width' }).click()
    assert.equal((await state()).zoom, 'page-width')
    assert.equal(await page.getByRole('button', { name: /^Zoom/ }).textContent(), '87%')

    await page.getByRole('button', { name: 'Mode, Editing' }).click()
    await page.getByRole('menuitemradio', { name: /Suggesting/ }).click()
    assert.equal((await state()).mode, 'suggesting')
    await page.getByRole('button', { name: 'Mode, Suggesting' }).waitFor()

    await page.getByRole('button', { name: 'Alignment' }).click()
    await page.getByRole('menuitem', { name: 'Center' }).click()
    await page.getByRole('button', { name: 'Align left' }).click()
    assert.deepEqual((await state()).log.slice(-2), ['align-center', 'align-left'])
    assert.deepEqual(errors, [])
  }

  // The side panel's width: the menus fold into one button, nothing overflows the page.
  {
    const { page, errors, state } = await open('?width=320&dark', { width: 320, height: 640 })
    const bar = page.getByRole('menubar', { name: 'Menu bar' })
    assert.equal(await bar.isVisible(), false, 'the menu bar folds')
    const menus = page.getByRole('button', { name: 'Menus', exact: true })
    assert.equal(await menus.isVisible(), true)
    assert.equal((await page.getByRole('button', { name: 'Search the menus' }).innerText()).trim(), '', 'the search keeps only its icon')
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320, 'nothing overflows the page')
    // The toolbar scrolls sideways instead of wrapping or overflowing.
    const toolbar = page.getByRole('toolbar', { name: 'Formatting' })
    assert.ok(await toolbar.evaluate((element) => element.scrollWidth > element.clientWidth), 'the toolbar scrolls')
    assert.ok((await toolbar.boundingBox()).width <= 320)
    // The mode switch shows only its icon in a narrow header.
    assert.equal((await page.getByRole('button', { name: 'Mode, Editing' }).innerText()).trim(), '')
    await menus.click()
    // One list of every menu's commands, submenus inline, that fits the panel.
    const folded = page.getByRole('menu')
    assert.deepEqual(await folded.locator('[role=group][data-menu]').evaluateAll((groups) => groups.map((group) => group.getAttribute('aria-label'))), ['File', 'Edit', 'View', 'Insert', 'Format'])
    const foldedBox = await folded.boundingBox()
    assert.ok(foldedBox.x >= 0 && foldedBox.x + foldedBox.width <= 320, 'the folded menu fits the panel')
    await folded.getByRole('group', { name: 'Download' }).getByRole('menuitem', { name: 'Microsoft Word (.docx)' }).click()
    assert.deepEqual((await state()).log, ['download-docx'])
    await page.getByRole('button', { name: 'Search the menus' }).click()
    const search = page.getByRole('combobox', { name: 'Search the menus' })
    await search.fill('undo')
    const box = await page.getByRole('dialog').boundingBox()
    assert.ok(box.x >= 0 && box.x + box.width <= 320, 'the search fits the panel')
    await search.press('Enter')
    assert.deepEqual((await state()).log, ['download-docx', 'undo'])
    assert.deepEqual(errors, [])
  }
  console.log('office chrome: menus, search, toolbar controls, and narrow layout work')
} finally {
  await browser?.close()
  await server?.close()
}

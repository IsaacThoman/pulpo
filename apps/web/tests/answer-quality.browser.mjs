// Run with node apps/web/tests/answer-quality.browser.mjs after building contracts and client-core.
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { createServer } from 'vite'

const root = new URL('..', import.meta.url).pathname
const screenshots = process.env.PULPO_SCREENSHOT_DIR
const createdAt = '2026-11-28T12:00:00.000Z'
const preview = {
  chat: { id: 'chat', title: 'Choosing a cordless vacuum', modelId: 'Pulpo', createdAt },
  responses: [
    ['r1', 'Should I get the spare battery?', 'At 120 minutes a day, one pack falls short by at least 30 minutes. I’d take the spare.'],
    ['r2', 'How long until it pays for itself?', 'At $25 per hour and 250 workdays, about 9.5 months.'],
  ].map(([id, question, text]) => ({
    id, modelId: 'Pulpo', model: null, createdAt, status: 'completed', input: [{ role: 'user', content: question }],
    output: [{ type: 'message', content: [{ type: 'output_text', text }] }],
  })),
}
let server, browser
try {
  if (screenshots) await mkdir(screenshots, { recursive: true })
  server = await createServer({ root, logLevel: 'error', server: { host: '127.0.0.1', port: 0 } })
  await server.listen()
  browser = await chromium.launch()
  const errors = []
  for (const width of [840, 360]) {
    const page = await browser.newPage({ viewport: { width, height: 850 }, locale: 'en-US' })
    page.on('pageerror', error => errors.push(error.message))
    const capture = async name => {
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
      if (screenshots) await page.screenshot({ path: join(screenshots, `${name}-${width}.png`), fullPage: true, animations: 'disabled' })
    }
    const path = server.resolvedUrls.local[0] + 'tests/answer-quality/index.html?' + (width < 400 ? 'dark&' : '')
    await page.goto(path)
    const save = page.getByRole('slider', { name: 'Time saved per pool' })
    await save.waitFor()
    await page.getByText('120 min', { exact: true }).waitFor()
    await capture('calculator')
    await save.press('Home')
    await page.getByText('No payback').waitFor()
    assert.equal(await page.getAttribute('body', 'data-submission'), null)
    await page.getByRole('button', { name: 'Use these numbers' }).click()
    assert.match(await page.getAttribute('body', 'data-submission'), /Time saved per pool.*0/)
    await page.getByRole('button', { name: 'Reset' }).click()
    await page.getByRole('button', { name: /View source/ }).click()
    await page.getByText('Cordless vacuum specifications').waitFor()
    await capture('source')
    await page.route('**/api/chats/chat/share-preview', route => route.fulfill({ json: { preview, revision: 'r' } }))
    await page.route('**/api/chat-shares?chatId=chat', route => route.fulfill({ json: { data: [] } }))
    await page.goto(path + 'share')
    const modal = page.getByRole('dialog')
    await modal.getByText('At $25 per hour', { exact: false }).waitFor()
    await modal.getByRole('combobox').selectOption('r1')
    assert.equal(await modal.getByText(/9.5 months/).count(), 0)
    await capture('snapshot')
    await modal.getByRole('switch').click()
    await modal.getByText(/future replies/).waitFor()
    assert.equal(await modal.getByText(/9.5 months/).count(), 1)
    await page.close()
  }
  assert.deepEqual(errors, [])
  console.log('Answer components passed in Chromium at 360px and 840px')
} finally {
  await browser?.close()
  await server?.close()
}

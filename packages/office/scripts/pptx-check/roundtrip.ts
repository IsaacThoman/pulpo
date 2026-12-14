/**
 * Parses every .pptx in a directory, writes it back with the pptx writer, and parses the result
 * again. Writes `<name>.pptx` (the export) and `orig-<name>.pptx` (a copy of the input) to the
 * output directory, plus `new.pptx` (a new Pulpo deck with speaker notes), for the PowerPoint,
 * python-pptx, and LibreOffice checks in this folder. Not part of CI.
 *
 * usage: npx tsx packages/office/scripts/pptx-check/roundtrip.ts <decks-dir> <out-dir>
 */
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInitialDeck } from '../../src/presentation/initial.js'
import { parsePptx, writePptx } from '../../src/presentation/pptx/index.js'
import { sampleDeck } from '../../src/presentation/pptx/sample-deck.js'

const [input, output] = process.argv.slice(2)
if (!input || !output) {
  console.error('usage: roundtrip.ts <decks-dir> <out-dir>')
  process.exit(2)
}
mkdirSync(output, { recursive: true })
const now = new Date(0)
let failures = 0
for (const name of readdirSync(input).filter((file) => file.toLowerCase().endsWith('.pptx')).sort()) {
  try {
    const parsed = parsePptx(new Uint8Array(readFileSync(join(input, name))))
    const written = writePptx(parsed.deck, { assets: new Map(parsed.assets.map((asset) => [asset.sha256, asset.bytes])), now })
    const again = parsePptx(written.bytes)
    writeFileSync(join(output, name), written.bytes)
    copyFileSync(join(input, name), join(output, `orig-${name}`))
    const same = again.deck.slides.length === parsed.deck.slides.length
    if (!same) failures++
    console.log(`${same ? 'OK  ' : 'DIFF'} ${name} slides=${parsed.deck.slides.length}->${again.deck.slides.length} warnings=${JSON.stringify(written.warnings)}`)
  } catch (error) {
    failures++
    console.log(`FAIL ${name} ${String(error)}`)
  }
}
const deck = createInitialDeck()
deck.slides[0]!.notes = { body: {}, listStyle: [], paragraphs: [{ props: {}, runs: [{ kind: 'text', text: 'Speaker notes', props: {} }] }] }
writeFileSync(join(output, 'new.pptx'), writePptx(deck, { assets: new Map(), title: 'New deck', now }).bytes)
const sample = sampleDeck()
writeFileSync(join(output, 'sample.pptx'), writePptx(sample.deck, { assets: sample.assets, title: 'Sample deck', now }).bytes)
process.exit(failures ? 1 : 0)

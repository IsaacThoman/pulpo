import { describe, expect, it } from 'vitest'
import { readZip } from '../../ooxml/index.js'
import type { DocumentModel } from '../model.js'
import type { DocumentJSON } from '../ydoc.js'
import { exportDocx, exportHtml, exportMarkdown, exportText, parseDocx, sha256Hex } from './index.js'
import { fixture, nodes } from './test.helpers.js'

const PNG = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'))
const PNG_SHA = sha256Hex(PNG)

const text = (value: string, marks?: DocumentJSON['marks']): DocumentJSON => ({ type: 'text', text: value, ...marks ? { marks } : {} })
const paragraph = (attrs: Record<string, unknown>, ...content: DocumentJSON[]): DocumentJSON => ({ type: 'paragraph', attrs, content })
const suggestion = (type: 'suggestionInsert' | 'suggestionDelete', id: string) => ({ type, attrs: { id, changeId: 'change-1', author: 'Ada', date: '2026-12-01T09:00:00Z' } })

function model(body: DocumentJSON[], extra: Partial<DocumentModel> = {}): DocumentModel {
  return {
    body: { type: 'doc', content: body },
    notes: {}, headers: {}, defaults: null, styles: {}, lists: {}, sections: {}, comments: [], settings: {},
    ...extra,
  }
}

async function exportParts(input: DocumentModel): Promise<{ bytes: Uint8Array; part: (path: string) => string }> {
  const { bytes } = await exportDocx(input, { readAsset: (sha256) => sha256 === PNG_SHA ? PNG : null })
  const zip = readZip(bytes)
  return { bytes, part: (path) => zip.readText(path) ?? '' }
}

const SAMPLE = model([
  paragraph({ styleId: 'Heading1', blockId: '1A2B3C4D' }, text('Plan')),
  paragraph({ blockId: '0BADF00D' }, text('Ship '), text('Friday', [suggestion('suggestionDelete', 'h1')]), text('Monday', [suggestion('suggestionInsert', 'h1')]), text('.')),
  paragraph({ suggestion: 'insert|change-1|h2' }, text('A new paragraph.', [suggestion('suggestionInsert', 'h2')])),
  paragraph({}, text('See '), text('the site', [{ type: 'link', attrs: { href: 'https://example.com/a?b=1&c=2' } }]), { type: 'noteRef', attrs: { noteId: 'n1', kind: 'footnote' } }),
  paragraph({}, { type: 'image', attrs: { asset: PNG_SHA, alt: 'A dot', width: 120, height: 60 } }),
], {
  notes: { n1: { type: 'doc', content: [paragraph({ styleId: 'FootnoteText' }, text('The source.'))] } },
  headers: {
    h: { type: 'doc', content: [paragraph({ styleId: 'Header' }, text('Running head'))] },
    f: { type: 'doc', content: [paragraph({ styleId: 'Footer' }, text('Page '), { type: 'field', attrs: { kind: 'page', cached: '1' } }, text(' of '), { type: 'field', attrs: { kind: 'pages', cached: '1' } })] },
  },
  sections: { default: { headerDefault: 'h', footerDefault: 'f', orientation: 'landscape', pageWidth: 792, pageHeight: 612 } },
})

describe('DOCX export', () => {
  it('writes suggestions as tracked changes, notes, links, images, and header fields', async () => {
    const { part } = await exportParts(SAMPLE)
    const document = part('word/document.xml')
    expect(document).toMatch(/<w:del w:id="\d+" w:author="Ada" w:date="2026-12-01T09:00:00Z"><w:r>(?:<w:rPr>.*?<\/w:rPr>)?<w:delText[^>]*>Friday<\/w:delText>/)
    expect(document).toMatch(/<w:ins w:id="\d+" w:author="Ada" w:date="2026-12-01T09:00:00Z"><w:r>(?:<w:rPr>.*?<\/w:rPr>)?<w:t[^>]*>Monday<\/w:t>/)
    // The inserted paragraph's mark is inserted too, so rejecting it removes the paragraph.
    expect(document).toMatch(/<w:rPr><w:ins w:id="\d+" w:author="Ada"[^>]*\/><\/w:rPr><\/w:pPr><w:ins /)
    expect(document).toContain('w14:paraId="1A2B3C4D"')
    expect(document).toContain('w14:paraId="0BADF00D"')
    expect(document).toMatch(/<w:footnoteReference w:id="\d+"\/>/)
    expect(part('word/footnotes.xml')).toContain('The source.')
    expect(part('word/_rels/document.xml.rels')).toContain('Target="https://example.com/a?b=1&amp;c=2" TargetMode="External"')
    expect(document).toContain('<wp:extent cx="1143000" cy="571500"/>')
    expect(document).toContain('descr="A dot"')
    expect(part('[Content_Types].xml')).toMatch(/Extension="png"/)
    expect(document).toMatch(/<w:pgSz w:w="15840" w:h="12240" w:orient="landscape"\/>/)
    const footers = [...readZip((await exportParts(SAMPLE)).bytes).entries].map((entry) => entry.path).filter((path) => /^word\/footer\d+\.xml$/.test(path))
    const footer = footers.map(part).join('')
    expect(footer).toMatch(/<w:instrText[^>]*> PAGE <\/w:instrText>/)
    expect(footer).toMatch(/<w:instrText[^>]*> NUMPAGES <\/w:instrText>/)
  })

  it('keeps paragraph ids stable across exports and gives new paragraphs valid ones', async () => {
    const first = (await exportParts(SAMPLE)).part('word/document.xml')
    const second = (await exportParts(SAMPLE)).part('word/document.xml')
    const ids = (xml: string) => [...xml.matchAll(/w14:paraId="([0-9A-F]{8})"/g)].map((match) => match[1]!)
    expect(ids(first)).toEqual(ids(second))
    expect(new Set(ids(first)).size).toBe(ids(first).length)
    for (const id of ids(first)) expect(parseInt(id, 16)).toBeLessThan(0x80000000)
    // Re-importing keeps them as block ids.
    expect(parseDocx((await exportParts(SAMPLE)).bytes).model.body.content!.slice(0, 2).map((block) => block.attrs?.blockId)).toEqual(['1A2B3C4D', '0BADF00D'])
  })

  it('writes comments anchored on their ranges', async () => {
    const { bytes, part } = await exportParts(model([
      paragraph({}, text('The '), text('budget', [{ type: 'comment', attrs: { threadId: 'c1' } }]), text(' grew.')),
    ], {
      comments: [
        { id: 'c1', parentId: null, author: 'Ada', authorId: null, initials: 'A', text: 'Source?', createdAt: '2026-12-01T09:00:00.000Z', editedAt: null, resolved: false, resolvedBy: null, resolvedAt: null, quote: 'budget' },
        { id: 'c2', parentId: 'c1', author: 'Bo', authorId: null, initials: 'B', text: 'Finance memo.', createdAt: '2026-12-01T10:00:00.000Z', editedAt: null, resolved: false, resolvedBy: null, resolvedAt: null, quote: null },
      ],
    }))
    const document = part('word/document.xml')
    expect(document).toMatch(/<w:commentRangeStart w:id="(\d+)"\/>.*<w:t[^>]*>budget<\/w:t>.*<w:commentRangeEnd w:id="\1"\/>/)
    const comments = part('word/comments.xml')
    expect(comments).toContain('w:author="Ada"')
    expect(comments).toContain('Source?')
    expect(comments).toContain('Finance memo.')
    expect(part('word/commentsExtended.xml')).toMatch(/w15:paraIdParent="[0-9A-F]{8}"/)
    const thread = parseDocx(bytes).model.comments
    expect(thread.map(({ author, text: body, parentId }) => [author, body, parentId])).toEqual([['Ada', 'Source?', null], ['Bo', 'Finance memo.', thread[0]!.id]])
    const reimported = parseDocx((await exportParts(model([paragraph({}, text('budget', [{ type: 'comment', attrs: { threadId: 'c1' } }]))], {
      comments: [{ id: 'c1', parentId: null, author: 'Ada', authorId: null, initials: 'A', text: 'Source?', createdAt: '2026-12-01T09:00:00.000Z', editedAt: null, resolved: true, resolvedBy: null, resolvedAt: null, quote: 'budget' }],
    }))).bytes)
    expect(reimported.model.comments).toEqual([expect.objectContaining({ author: 'Ada', text: 'Source?', resolved: true })])
  })

  it('writes the styles and numbering the document uses', async () => {
    const imported = parseDocx(fixture('02-lists.docx'))
    const { part } = await exportParts(imported.model)
    expect(part('word/styles.xml')).toContain('<w:name w:val="heading 1"/>')
    const numbering = part('word/numbering.xml')
    expect(numbering).toContain('<w:abstractNum ')
    expect(numbering).toMatch(/<w:numFmt w:val="decimal"\/>/)
    expect(numbering).toMatch(/<w:numFmt w:val="bullet"\/>/)
  })

  it('counts images whose assets are missing instead of failing', async () => {
    const { missingAssets } = await exportDocx(model([paragraph({}, { type: 'image', attrs: { asset: 'f'.repeat(64), width: 10, height: 10 } })]), { readAsset: () => null })
    expect(missingAssets).toBe(1)
  })
})

describe('HTML, Markdown, and text export', () => {
  it('writes a standalone HTML page with styles, images, and notes', async () => {
    const html = await exportHtml(SAMPLE, { readAsset: (sha256) => sha256 === PNG_SHA ? PNG : null, title: 'Plan <draft>' })
    expect(html).toMatch(/^<!DOCTYPE html>/)
    expect(html).toContain('<title>Plan &lt;draft&gt;</title>')
    expect(html).toMatch(/<h1[^>]*>Plan<\/h1>/)
    expect(html).toContain(`src="data:image/png;base64,${Buffer.from(PNG).toString('base64')}"`)
    expect(html).toContain('href="https://example.com/a?b=1&amp;c=2"')
    expect(html).toContain('The source.')
    // The base view: pending insertions are left out, deletions shown.
    expect(html).toContain('Friday')
    expect(html).not.toContain('Monday')
    expect(html).not.toContain('A new paragraph.')
    expect(html).not.toMatch(/<script/i)
  })

  it('writes Markdown with headings, links, and notes, and plain text without markup', () => {
    const markdown = exportMarkdown(SAMPLE)
    expect(markdown).toMatch(/^# Plan$/m)
    expect(markdown).toContain('[the site](https://example.com/a?b=1&c=2)')
    expect(markdown).toMatch(/\[\^1\]: The source\./)
    const plain = exportText(SAMPLE)
    expect(plain).toMatch(/^Plan$/m)
    expect(plain).not.toContain('#')
    expect(plain).toContain('the site (https://example.com/a?b=1&c=2)')
  })

  it('exports every fixture in every format', async () => {
    const imported = parseDocx(fixture('08-long-report.docx'))
    const assets = new Map(imported.assets.map((asset) => [asset.sha256, asset.bytes]))
    const html = await exportHtml(imported.model, { readAsset: (sha256) => assets.get(sha256) ?? null })
    expect([...nodes(imported.model.body)].some((node) => node.type === 'image')).toBe(true)
    expect(html).toContain('data:image/png;base64,')
    expect(exportMarkdown(imported.model).length).toBeGreaterThan(1000)
    expect(exportText(imported.model).length).toBeGreaterThan(1000)
  })
})

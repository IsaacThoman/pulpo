import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { readDocumentModel } from '../model.js'
import type { DocumentJSON } from '../ydoc.js'
import { DocxError, importDocx, parseDocx, sha256Hex } from './index.js'
import { craftZip } from '../../ooxml/zip.test.helpers.js'
import { buildDocx, CONTENT_TYPES, nodes, wordPart } from './test.helpers.js'

const PNG = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'))

/** An EMF header (record type 1, " EMF" signature at byte 40): enough to be recognized. */
function emf(): Uint8Array {
  const bytes = new Uint8Array(108)
  bytes.set([0x01, 0, 0, 0, 108, 0, 0, 0])
  bytes.set([0x20, 0x45, 0x4d, 0x46], 40)
  return bytes
}

const channelDistance = (left: string, right: string) => Math.max(...[1, 3, 5].map((index) => Math.abs(parseInt(left.slice(index, index + 2), 16) - parseInt(right.slice(index, index + 2), 16))))
const paragraphs = (body: string) => parseDocx(buildDocx(body)).model.body.content ?? []
const texts = (node: DocumentJSON) => [...nodes(node)].filter((item) => item.type === 'text').map((item) => item.text).join('')

function picture(relationshipId: string, options: { cx?: number; cy?: number; descr?: string } = {}): string {
  return `<w:r><w:drawing><wp:inline><wp:extent cx="${options.cx ?? 952500}" cy="${options.cy ?? 476250}"/><wp:docPr id="1" name="Picture 1" descr="${options.descr ?? ''}"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="0" name="p"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${relationshipId}"/></pic:blipFill><pic:spPr/></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`
}

describe('DOCX import', () => {
  it('reads styles with basedOn chains, theme fonts and colours, and document defaults', () => {
    const theme = `<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="T"><a:themeElements><a:clrScheme name="c"><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="44546A"/></a:dk2><a:lt2><a:srgbClr val="E7E6E6"/></a:lt2><a:accent1><a:srgbClr val="4472C4"/></a:accent1><a:accent2><a:srgbClr val="ED7D31"/></a:accent2><a:accent3><a:srgbClr val="A5A5A5"/></a:accent3><a:accent4><a:srgbClr val="FFC000"/></a:accent4><a:accent5><a:srgbClr val="5B9BD5"/></a:accent5><a:accent6><a:srgbClr val="70AD47"/></a:accent6><a:hlink><a:srgbClr val="0563C1"/></a:hlink><a:folHlink><a:srgbClr val="954F72"/></a:folHlink></a:clrScheme><a:fontScheme name="f"><a:majorFont><a:latin typeface="Georgia"/></a:majorFont><a:minorFont><a:latin typeface="Verdana"/></a:minorFont></a:fontScheme></a:themeElements></a:theme>`
    const styles = wordPart('styles', '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:asciiTheme="minorHAnsi" w:hAnsiTheme="minorHAnsi"/><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults>'
      + '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>'
      + '<w:style w:type="paragraph" w:styleId="Berschrift1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:rFonts w:asciiTheme="majorHAnsi" w:hAnsiTheme="majorHAnsi"/><w:color w:val="2F5496" w:themeColor="accent1" w:themeShade="BF"/><w:sz w:val="32"/></w:rPr></w:style>'
      + '<w:style w:type="paragraph" w:customStyle="1" w:styleId="Fancy"><w:name w:val="Fancy"/><w:basedOn w:val="Berschrift1"/><w:rPr><w:i/><w:color w:val="8EAADB" w:themeColor="accent1" w:themeTint="99"/></w:rPr></w:style>'
      + '<w:style w:type="character" w:default="1" w:styleId="DefaultParagraphFont"><w:name w:val="Default Paragraph Font"/></w:style>')
    const { model } = parseDocx(buildDocx('<w:p><w:pPr><w:pStyle w:val="Fancy"/></w:pPr><w:r><w:t>Hello</w:t></w:r></w:p><w:p><w:pPr><w:pStyle w:val="Berschrift1"/></w:pPr><w:r><w:t>Title</w:t></w:r></w:p>', [
      { path: 'word/styles.xml', relType: 'styles', contentType: CONTENT_TYPES.styles, content: styles },
      { path: 'word/theme/theme1.xml', relType: 'theme', contentType: CONTENT_TYPES.theme, content: theme },
    ]))
    expect(model.defaults).toMatchObject({ run: { fontFamily: 'Verdana', fontSize: 11 } })
    // A localized heading id takes Pulpo's, so headings and the outline work on it.
    expect(model.styles.Heading1).toMatchObject({ basedOn: 'Normal', builtin: true, run: { fontFamily: 'Georgia', fontSize: 16, color: '#2f5496' }, paragraph: { keepWithNext: true, outlineLevel: 0 } })
    expect(model.styles.Fancy).toMatchObject({ basedOn: 'Heading1', run: { italic: true } })
    // Tints and shades scale HSL luminance as Word does (Word shows #8EAADB; rounding differs by one).
    expect(channelDistance(model.styles.Fancy!.run.color!, '#8eaadb')).toBeLessThanOrEqual(1)
    expect(model.styles.DefaultParagraphFont).toBeUndefined()
    expect(model.body.content?.map((block) => block.attrs?.styleId)).toEqual(['Fancy', 'Heading1'])
  })

  it('keeps custom theme colours and their transforms in preserved drawings', () => {
    const theme = '<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:themeElements><a:clrScheme name="Office"><a:accent1><a:srgbClr val="156082"/></a:accent1></a:clrScheme></a:themeElements></a:theme>'
    const body = '<w:p><w:r><w:drawing><wp:inline><a:graphic><a:graphicData uri="shape"><a:solidFill><a:schemeClr val="accent1"><a:tint val="40000"/></a:schemeClr></a:solidFill></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>'
    const { model } = parseDocx(buildDocx(body, [{ path: 'word/theme/theme1.xml', relType: 'theme', contentType: CONTENT_TYPES.theme, content: theme }]))
    const xml = model.body.content?.[0]?.content?.[0]?.attrs?.xml
    expect(xml).toContain('srgbClr val="156082"')
    expect(xml).toContain('tint val="40000"')
  })

  it('reads numbering as list definitions with levels', () => {
    const numbering = wordPart('numbering', '<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="3"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl><w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="lowerLetter"/><w:lvlText w:val="%2)"/></w:lvl></w:abstractNum><w:num w:numId="5"><w:abstractNumId w:val="0"/></w:num>')
    const { model } = parseDocx(buildDocx('<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="5"/></w:numPr></w:pPr><w:r><w:t>one</w:t></w:r></w:p><w:p><w:pPr><w:numPr><w:ilvl w:val="1"/><w:numId w:val="5"/></w:numPr></w:pPr><w:r><w:t>one-a</w:t></w:r></w:p>', [
      { path: 'word/numbering.xml', relType: 'numbering', contentType: CONTENT_TYPES.numbering, content: numbering },
    ]))
    const [first, second] = model.body.content!
    expect(first!.attrs).toMatchObject({ listId: '5', listLevel: 0 })
    expect(second!.attrs).toMatchObject({ listId: '5', listLevel: 1 })
    expect(model.lists['5']!.levels.slice(0, 2)).toEqual([
      expect.objectContaining({ format: 'decimal', text: '%1.', start: 3, indentLeft: 36, hanging: 18 }),
      expect.objectContaining({ format: 'lowerLetter', text: '%2)', start: 1 }),
    ])
  })

  it('reads vertical merges and skipped grid columns', () => {
    const [table] = paragraphs('<w:tbl><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="3000"/></w:tblGrid>'
      + '<w:tr><w:tc><w:tcPr><w:vMerge w:val="restart"/></w:tcPr><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>B</w:t></w:r></w:p></w:tc></w:tr>'
      + '<w:tr><w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p/></w:tc><w:tc><w:p><w:r><w:t>C</w:t></w:r></w:p></w:tc></w:tr>'
      + '<w:tr><w:trPr><w:gridBefore w:val="1"/></w:trPr><w:tc><w:p><w:r><w:t>D</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:p/>')
    expect(table!.type).toBe('table')
    const rows = table!.content!
    expect(rows[0]!.content!.map((cell) => [texts(cell), cell.attrs?.rowspan ?? 1, cell.attrs?.colwidth])).toEqual([['A', 2, [133]], ['B', 1, [200]]])
    expect(rows[1]!.content!.map(texts)).toEqual(['C'])
    // The skipped column is an empty, borderless cell, so the grid stays rectangular.
    expect(rows[2]!.content!.map(texts)).toEqual(['', 'D'])
    expect(rows[2]!.content![0]!.attrs?.borders).toMatchObject({ top: { style: 'none' }, left: { style: 'none' } })
  })

  it('turns tracked changes into suggestions and counts them', () => {
    const result = parseDocx(buildDocx('<w:p><w:r><w:t xml:space="preserve">Ship </w:t></w:r><w:del w:id="1" w:author="Ada" w:date="2026-01-01T00:00:00Z"><w:r><w:delText>Friday</w:delText></w:r></w:del><w:ins w:id="2" w:author="Ada" w:date="2026-01-01T00:00:00Z"><w:r><w:t>Monday</w:t></w:r></w:ins></w:p>'
      + '<w:p><w:pPr><w:rPr><w:ins w:id="3" w:author="Bo" w:date="2026-01-02T00:00:00Z"/></w:rPr></w:pPr><w:ins w:id="4" w:author="Bo" w:date="2026-01-02T00:00:00Z"><w:r><w:t>New paragraph</w:t></w:r></w:ins></w:p>'))
    const [first] = result.model.body.content!
    const marks = first!.content!.map((item) => [item.text, item.marks?.map((mark) => mark.type).join() ?? ''])
    expect(marks).toEqual([['Ship ', ''], ['Friday', 'suggestionDelete'], ['Monday', 'suggestionInsert']])
    expect(first!.content![1]!.marks![0]!.attrs).toMatchObject({ changeId: 'import', author: 'Ada', date: '2026-01-01T00:00:00Z' })
    expect(result.stats.trackedChanges).toBeGreaterThan(0)
    expect(result.summary).toMatch(/tracked change/)
  })

  it('reads fields, bookmarks, internal links, and symbol fonts', () => {
    const [top, page, link] = paragraphs('<w:p><w:bookmarkStart w:id="0" w:name="target"/><w:r><w:t>Top</w:t></w:r><w:bookmarkEnd w:id="0"/></w:p>'
      + '<w:p><w:r><w:t xml:space="preserve">Page </w:t></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>3</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r><w:r><w:t xml:space="preserve"> of </w:t></w:r><w:fldSimple w:instr="NUMPAGES"><w:r><w:t>9</w:t></w:r></w:fldSimple></w:p>'
      + '<w:p><w:hyperlink w:anchor="target"><w:r><w:t>go up</w:t></w:r></w:hyperlink><w:r><w:sym w:font="Wingdings" w:char="F0E0"/></w:r></w:p>')
    expect(top!.attrs?.bookmarks).toEqual(['target'])
    expect(page!.content!.filter((item) => item.type === 'field').map((item) => item.attrs)).toEqual([
      expect.objectContaining({ kind: 'page', cached: '3' }),
      expect.objectContaining({ kind: 'pages', cached: '9' }),
    ])
    expect(link!.content![0]).toMatchObject({ text: 'go up', marks: [{ type: 'link', attrs: { href: '#target' } }] })
    // Wingdings' arrow is mapped to its Unicode character.
    expect(link!.content![1]!.text).toBe('→')
  })

  it('takes the alternate content branch it understands, and drops hidden text', () => {
    const result = parseDocx(buildDocx('<w:p><mc:AlternateContent><mc:Choice Requires="w14"><w:r><w:t>choice</w:t></w:r></mc:Choice><mc:Fallback><w:r><w:t>fallback</w:t></w:r></mc:Fallback></mc:AlternateContent></w:p>'
      + '<w:p xmlns:w99="urn:unknown"><mc:AlternateContent><mc:Choice Requires="w99"><w:r><w:t>future</w:t></w:r></mc:Choice><mc:Fallback><w:r><w:t>fallback</w:t></w:r></mc:Fallback></mc:AlternateContent></w:p>'
      + '<w:p><w:r><w:rPr><w:vanish/></w:rPr><w:t>hidden</w:t></w:r><w:r><w:t>shown</w:t></w:r></w:p>'))
    expect(result.model.body.content!.map(texts)).toEqual(['choice', 'fallback', 'shown'])
    expect(result.unsupported).toEqual([expect.objectContaining({ code: 'dropped', count: 1 })])
  })

  it('stores pictures as assets by SHA-256 with their size and alt text', () => {
    const result = parseDocx(buildDocx(`<w:p>${picture('rId1', { descr: 'A dot' })}</w:p>`, [{ path: 'word/media/image1.png', relType: 'image', content: PNG }]))
    const sha256 = createHash('sha256').update(PNG).digest('hex')
    expect(result.assets).toEqual([expect.objectContaining({ sha256, mimeType: 'image/png', width: 1, height: 1 })])
    const image = [...nodes(result.model.body)].find((node) => node.type === 'image')
    expect(image?.attrs).toMatchObject({ asset: sha256, alt: 'A dot', width: 100, height: 50 })
    expect(result.stats.images).toBe(1)
  })

  it('converts pictures browsers cannot show when it can, and reports those it cannot', async () => {
    const bytes = buildDocx(`<w:p>${picture('rId1')}</w:p>`, [{ path: 'word/media/image1.emf', relType: 'image', content: emf() }])
    const kept = await importDocx(bytes)
    expect(kept.assets).toEqual([expect.objectContaining({ mimeType: 'image/emf', convert: true })])
    expect(kept.warnings).toEqual([expect.objectContaining({ code: 'images_not_shown', count: 1 })])

    const converted = await importDocx(bytes, { convertImage: async () => PNG })
    expect(converted.warnings).toEqual([])
    expect(converted.assets).toEqual([expect.objectContaining({ sha256: sha256Hex(PNG), mimeType: 'image/png' })])
    const doc = new Y.Doc()
    Y.applyUpdate(doc, converted.update)
    const image = [...nodes(readDocumentModel(doc).body)].find((node) => node.type === 'image')
    expect(image?.attrs?.asset).toBe(sha256Hex(PNG))

    const failing = await importDocx(bytes, { convertImage: async () => { throw new Error('converter down') } })
    expect(failing.warnings).toEqual([expect.objectContaining({ code: 'images_not_shown' })])
  })

  it('reads headers, footers, footnotes, and comments', () => {
    const body = '<w:p><w:commentRangeStart w:id="0"/><w:r><w:t>Claim</w:t></w:r><w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r><w:r><w:footnoteReference w:id="1"/></w:r></w:p>'
      + '<w:sectPr><w:headerReference w:type="default" r:id="rId1"/><w:footerReference w:type="default" r:id="rId2"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>'
    const result = parseDocx(buildDocx(body, [
      { path: 'word/header1.xml', relType: 'header', contentType: CONTENT_TYPES.header, content: wordPart('hdr', '<w:p><w:r><w:t>Running head</w:t></w:r></w:p>') },
      { path: 'word/footer1.xml', relType: 'footer', contentType: CONTENT_TYPES.footer, content: wordPart('ftr', '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>PAGE</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>') },
      { path: 'word/footnotes.xml', relType: 'footnotes', contentType: CONTENT_TYPES.footnotes, content: wordPart('footnotes', '<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote><w:footnote w:id="1"><w:p><w:r><w:footnoteRef/></w:r><w:r><w:t xml:space="preserve"> A note.</w:t></w:r></w:p></w:footnote>') },
      { path: 'word/comments.xml', relType: 'comments', contentType: CONTENT_TYPES.comments, content: wordPart('comments', '<w:comment w:id="0" w:author="Ada" w:initials="A" w:date="2026-03-01T10:00:00Z"><w:p><w:r><w:t>Source?</w:t></w:r></w:p></w:comment>') },
    ]))
    const { model } = result
    const section = Object.values(model.sections)[0]!
    expect(section).toMatchObject({ pageWidth: 595.3, pageHeight: 841.9 })
    expect(texts(model.headers[section.headerDefault as string]!)).toBe('Running head')
    const footer = model.headers[section.footerDefault as string]!
    expect([...nodes(footer)].find((node) => node.type === 'field')?.attrs).toMatchObject({ kind: 'page' })
    const reference = [...nodes(model.body)].find((node) => node.type === 'noteRef')
    expect(reference?.attrs).toMatchObject({ kind: 'footnote' })
    expect(texts(model.notes[reference!.attrs!.noteId as string]!)).toBe('A note.')
    expect(model.comments).toEqual([expect.objectContaining({ author: 'Ada', initials: 'A', text: 'Source?', createdAt: '2026-03-01T10:00:00.000Z', parentId: null, quote: 'Claim', resolved: false })])
    const claim = model.body.content![0]!.content![0]!
    expect(claim.text).toBe('Claim')
    expect(claim.marks).toEqual([expect.objectContaining({ type: 'comment', attrs: expect.objectContaining({ threadId: model.comments[0]!.id }) })])
    expect(result.stats).toMatchObject({ comments: 1, footnotes: 1 })
  })

  it('reads Strict OOXML', () => {
    const transitional = buildDocx('<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Strict</w:t></w:r></w:p>')
    const strict = buildDocx('<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Strict</w:t></w:r></w:p>', [], { strict: true })
    expect(parseDocx(strict).model.body).toEqual(parseDocx(transitional).model.body)
  })

  it('refuses files that are not readable Word documents', () => {
    const fail = (bytes: Uint8Array) => {
      try {
        parseDocx(bytes)
      } catch (error) {
        return error instanceof DocxError ? [error.code, error.status] : error
      }
      return null
    }
    expect(fail(new TextEncoder().encode('just text'))).toEqual(['office_file_unreadable', 415])
    expect(fail(buildDocx('<w:p/>').slice(0, 200))).toEqual(['office_file_unreadable', 415])
    // A legacy binary (OLE compound file) renamed to .docx.
    const ole = new Uint8Array(1024)
    ole.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])
    expect(fail(ole)).toEqual(['office_file_unreadable', 415])
    expect(fail(craftZip([{ name: 'word/document.xml', content: '<w:document/>', flags: 1 }]))).toEqual(['office_file_encrypted', 422])
    expect(fail(craftZip([{ name: 'readme.txt', content: 'not a package' }]))).toEqual(['office_file_unreadable', 415])
  })
})

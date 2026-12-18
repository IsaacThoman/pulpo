import { describe, expect, it } from 'vitest'
import { readZip, writeZip } from '../../ooxml/index.js'
import { formatListNumber, normalizeListDefinition } from '../lists.js'
import type { DocumentModel } from '../model.js'
import type { DocumentJSON } from '../ydoc.js'
import { AssetRegistry, imageSize } from './assets.js'
import { OOXML_BUNDLE_MIME, OOXML_BUNDLE_PART } from './drawing.js'
import { DocxError, exportDocx, exportHtml, parseDocx, sha256Hex } from './index.js'
import { buildDocx, CONTENT_TYPES, nodes, wordPart } from './test.helpers.js'

const text = (value: string, marks?: DocumentJSON['marks']): DocumentJSON => ({ type: 'text', text: value, ...marks ? { marks } : {} })
const paragraph = (attrs: Record<string, unknown>, ...content: DocumentJSON[]): DocumentJSON => ({ type: 'paragraph', attrs, content })

function emptyModel(body: DocumentJSON[], extra: Partial<DocumentModel> = {}): DocumentModel {
  return {
    body: { type: 'doc', content: body },
    notes: {}, headers: {}, defaults: null, styles: {}, lists: {}, sections: {}, comments: [], settings: {},
    ...extra,
  }
}

describe('DOCX security & hostile-input hardening', () => {
  it('blocks disallowed roots and strips dangerous descendants in preservedComponent on export', async () => {
    const disallowedRoot = emptyModel([
      paragraph({}, {
        type: 'preservedInline',
        attrs: { kind: 'drawing', xml: '<w:altChunk xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" r:id="rId1" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"/>' },
      }),
    ])
    const { bytes: b1 } = await exportDocx(disallowedRoot, { readAsset: () => null })
    expect(readZip(b1).readText('word/document.xml')).not.toContain('altChunk')

    const dangerousDescendants = emptyModel([
      paragraph({}, {
        type: 'preservedInline',
        attrs: {
          kind: 'shape',
          xml: '<w:pict xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
            + '<v:shape id="s1"><v:textbox><w:txbxContent><w:p>'
            + '<w:altChunk r:id="rId9"/>'
            + '<w:r><w:fldChar w:fldCharType="begin"/><w:instrText>DDEAUTO cmd</w:instrText><w:fldChar w:fldCharType="end"/></w:r>'
            + '<w:activeX r:id="rId8"/><w:control r:id="rId7"/>'
            + '<w:r><w:t>Safe text</w:t></w:r>'
            + '</w:p></w:txbxContent></v:textbox></v:shape>'
            + '<o:OLEObject Type="Link" ProgID="Excel.Sheet" r:id="rId6"/>'
            + '</w:pict>',
        },
      }),
    ])
    const { bytes: b2 } = await exportDocx(dangerousDescendants, { readAsset: () => null })
    const docXml = readZip(b2).readText('word/document.xml') ?? ''
    expect(docXml).toContain('Safe text')
    expect(docXml).not.toContain('altChunk')
    expect(docXml).not.toContain('DDEAUTO')
    expect(docXml).not.toContain('fldChar')
    expect(docXml).not.toContain('instrText')
    expect(docXml).not.toContain('activeX')
    expect(docXml).not.toContain('w:control')
    expect(docXml).not.toContain('OLEObject')
  })

  it('strips VBA, ActiveX, and unsafe external targets from preserved bundles on import and export', async () => {
    const drawingXml = '<w:p><w:r><w:drawing><wp:inline>'
      + '<wp:extent cx="952500" cy="476250"/>'
      + '<wp:docPr id="1" name="Chart 1"><a:hlinkClick r:id="rId1"/></wp:docPr>'
      + '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart">'
      + '<c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="rId2"/>'
      + '<x:vba xmlns:x="urn:test" r:id="rId3" r:link="rId4" r:embed="rId5"/>'
      + '</a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>'

    const chartXml = '<?xml version="1.0"?><c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"/>'
    const docx = buildDocx(drawingXml, [
      { path: 'word/charts/chart1.xml', contentType: 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml', content: chartXml },
      { path: 'word/vbaProject.bin', contentType: 'application/vnd.ms-office.vbaProject', content: new Uint8Array([1, 2, 3]) },
      { path: 'word/activeX/activeX1.xml', contentType: 'application/vnd.ms-office.activeX+xml', content: '<ax/>' },
    ], {
      mainRels: [
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com/ok" TargetMode="External"/>',
        '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="charts/chart1.xml"/>',
        '<Relationship Id="rId3" Type="http://schemas.microsoft.com/office/2006/relationships/vbaProject" Target="vbaProject.bin"/>',
        '<Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="file:///etc/passwd" TargetMode="External"/>',
        '<Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/control" Target="activeX/activeX1.xml"/>',
      ].join(''),
    })
    const parsed = parseDocx(docx)
    // Non-.docm package still detects VBA/ActiveX and records macros_removed.
    expect(parsed.warnings).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'macros_removed' })]))
    const bundleAsset = parsed.assets.find((asset) => asset.mimeType === OOXML_BUNDLE_MIME)
    expect(bundleAsset).toBeDefined()
    const bundleZip = readZip(bundleAsset!.bytes)
    expect(bundleZip.entries.map((entry) => entry.path)).not.toContain('parts/word/vbaProject.bin')
    expect(bundleZip.entries.map((entry) => entry.path)).not.toContain('parts/word/activeX/activeX1.xml')
    const manifestText = bundleZip.readText('manifest.json') ?? ''
    expect(manifestText).toContain('https://example.com/ok')
    expect(manifestText).not.toContain('vbaProject')
    expect(manifestText).not.toContain('activeX')
    expect(manifestText).not.toContain('file:///etc/passwd')

    // Even if a malicious bundle asset is forged directly in Yjs, export strips VBA/ActiveX/unsafe externals.
    const maliciousBundle = writeZip([
      {
        path: 'manifest.json',
        data: JSON.stringify({
          version: 1,
          relationships: [
            { id: 'rId1', type: 'http://schemas.microsoft.com/office/2006/relationships/vbaProject', target: 'word/vbaProject.bin', external: false },
            { id: 'rId2', type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink', target: 'javascript:alert(1)', external: true },
            { id: 'rId3', type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image', target: 'https://evil.example/track.png', external: true },
            { id: 'rId4', type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink', target: 'https://safe.example/doc', external: true },
          ],
          parts: [
            { path: 'word/vbaProject.bin', contentType: 'application/vnd.ms-office.vbaProject', relationships: [] },
            { path: 'word/activeX/activeX1.bin', contentType: 'application/octet-stream', relationships: [] },
          ],
        }),
      },
      { path: 'parts/word/vbaProject.bin', data: new Uint8Array([0xde, 0xad]) },
      { path: 'parts/word/activeX/activeX1.bin', data: new Uint8Array([0xbe, 0xef]) },
    ])
    const sha = sha256Hex(maliciousBundle)
    const exported = await exportDocx(emptyModel([
      paragraph({}, {
        type: 'preservedInline',
        attrs: {
          kind: 'drawing',
          xml: '<w:drawing xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><wp:inline><wp:docPr id="1" name="d"><a:hlinkClick r:id="rId4"/></wp:docPr></wp:inline></w:drawing>',
          parts: { [OOXML_BUNDLE_PART]: sha },
        },
      }),
    ]), { readAsset: (digest) => digest === sha ? maliciousBundle : null })
    const outZip = readZip(exported.bytes)
    const outPaths = outZip.entries.map((entry) => entry.path).join('\n')
    expect(outPaths).not.toMatch(/vbaProject|activeX/i)
    const outRels = outZip.readText('word/_rels/document.xml.rels') ?? ''
    expect(outRels).toContain('https://safe.example/doc')
    expect(outRels).not.toContain('javascript:')
    expect(outRels).not.toContain('evil.example')
  })

  it('validates hyperlink hrefs on export (allowing https/mailto/tel/#anchor, dropping javascript/file)', async () => {
    const model = emptyModel([
      paragraph({},
        text('bad1', [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }]),
        text('bad2', [{ type: 'link', attrs: { href: 'file:///etc/passwd' } }]),
        text('good1', [{ type: 'link', attrs: { href: 'https://pulpo.app' } }]),
        text('good2', [{ type: 'link', attrs: { href: '#section1' } }]),
      ),
    ])
    const { bytes } = await exportDocx(model, { readAsset: () => null })
    const zip = readZip(bytes)
    const rels = zip.readText('word/_rels/document.xml.rels') ?? ''
    const docXml = zip.readText('word/document.xml') ?? ''
    expect(rels).toContain('https://pulpo.app')
    expect(rels).not.toContain('javascript:')
    expect(rels).not.toContain('file:///')
    expect(docXml).toContain('w:anchor="section1"')
    expect(docXml).toContain('bad1')
  })

  it('clamps huge gridBefore, gridAfter, gridSpan, and hMerge spans on import and export', async () => {
    const tableXml = '<w:tbl>'
      + '<w:tr><w:trPr><w:gridBefore w:val="5000000"/><w:gridAfter w:val="5000000"/></w:trPr>'
      + '<w:tc><w:tcPr><w:gridSpan w:val="999999"/></w:tcPr><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc>'
      + '<w:tc><w:tcPr><w:hMerge w:val="continue"/><w:gridSpan w:val="999999"/></w:tcPr><w:p/></w:tc>'
      + '</w:tr></w:tbl>'
    const parsed = parseDocx(buildDocx(tableXml))
    const table = parsed.model.body.content![0]!
    expect(table.type).toBe('table')
    const cells = table.content![0]!.content!
    const totalCols = cells.reduce((sum, cell) => sum + Number(cell.attrs?.colspan ?? 1), 0)
    expect(totalCols).toBeLessThanOrEqual(128)

    // Huge colspan forged in Yjs is also clamped on export.
    const forged = emptyModel([{
      type: 'table',
      content: [{
        type: 'tableRow',
        content: [{ type: 'tableCell', attrs: { colspan: 999_999, rowspan: 999_999 }, content: [paragraph({}, text('X'))] }],
      }],
    }])
    const { bytes } = await exportDocx(forged, { readAsset: () => null })
    const docXml = readZip(bytes).readText('word/document.xml') ?? ''
    expect(docXml).toContain('w:gridSpan w:val="128"')
    expect(docXml).not.toContain('999999')
  })

  it('caps list start/startOverrides and bounds letters() formatting', () => {
    expect(formatListNumber(1, 'lowerLetter')).toBe('a')
    expect(formatListNumber(27, 'lowerLetter')).toBe('aa')
    expect(formatListNumber(780, 'lowerLetter')).toBe('z'.repeat(30))
    expect(formatListNumber(781, 'lowerLetter')).toBe('781')
    expect(formatListNumber(10_000_000, 'lowerLetter')).toBe('10000000')
    expect(formatListNumber(10_000_000, 'upperLetter')).toBe('10000000')

    const normalized = normalizeListDefinition({
      levels: [{ format: 'lowerLetter', text: '%1.', start: 9_999_999 }],
      startOverrides: { '0': 8_888_888 },
    })
    expect(normalized?.levels[0]?.start).toBe(100_000)
    expect(normalized?.startOverrides?.['0']).toBe(100_000)

    const numbering = wordPart('numbering', '<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="99999999"/><w:numFmt w:val="lowerLetter"/><w:lvlText w:val="%1."/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="99999999"/></w:lvlOverride></w:num>')
    const parsed = parseDocx(buildDocx('<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>item</w:t></w:r></w:p>', [
      { path: 'word/numbering.xml', relType: 'numbering', contentType: CONTENT_TYPES.numbering, content: numbering },
    ]))
    expect(parsed.model.lists['1']?.levels[0]?.start).toBe(100_000)
    expect(parsed.model.lists['1']?.startOverrides?.['0']).toBe(100_000)
  })

  it('drops dangerous field instructions (DDEAUTO, INCLUDEPICTURE, etc.) to cached text on import and export', async () => {
    const fieldXml = (instr: string, cached: string) =>
      `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> ${instr} </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>${cached}</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>`
    const parsed = parseDocx(buildDocx(
      `<w:p>${fieldXml('DDEAUTO c:\\\\windows\\\\system32\\\\cmd.exe "/k calc"', 'evil')}`
      + `${fieldXml('INCLUDEPICTURE "https://evil.example/x.png"', 'pic')}`
      + `${fieldXml('REF _Ref123 \\\\h', 'Section 2')}`
      + `${fieldXml('PAGE', '7')}</w:p>`,
    ))
    const allNodes = [...nodes(parsed.model.body)]
    const fields = allNodes.filter((node) => node.type === 'field')
    expect(fields.map((node) => node.attrs?.instruction)).toEqual(['REF _Ref123 \\\\h', 'PAGE'])
    const allText = allNodes.filter((node) => node.type === 'text').map((node) => node.text).join('')
    expect(allText).toContain('evil')
    expect(allText).toContain('pic')

    // Forged DDEAUTO field in Yjs is also dropped to plain cached text on export.
    const forged = emptyModel([
      paragraph({},
        { type: 'field', attrs: { kind: 'other', instruction: 'DDEAUTO cmd.exe "/k calc"', cached: 'SafeText' } },
        { type: 'field', attrs: { kind: 'other', instruction: 'SEQ Figure \\* ARABIC', cached: '1' } },
      ),
    ])
    const { bytes } = await exportDocx(forged, { readAsset: () => null })
    const docXml = readZip(bytes).readText('word/document.xml') ?? ''
    expect(docXml).not.toContain('DDEAUTO')
    expect(docXml).toContain('SafeText')
    expect(docXml).toContain('SEQ Figure')
  })

  it('handles deeply nested w:sdt in tables without stack overflow and enforces AssetRegistry byte cap', () => {
    const depth = 80
    const openSdt = '<w:sdt><w:sdtContent>'.repeat(depth)
    const closeSdt = '</w:sdtContent></w:sdt>'.repeat(depth)
    const docx = buildDocx(`<w:tbl>${openSdt}<w:tr>${openSdt}<w:tc><w:p><w:r><w:t>deep</w:t></w:r></w:p></w:tc>${closeSdt}</w:tr>${closeSdt}</w:tbl>`)
    const parsed = parseDocx(docx)
    expect(parsed.unsupported).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'dropped' })]))

    // AssetRegistry byte cap throws office_file_too_large.
    const registry = new AssetRegistry(100)
    registry.addBinary(new Uint8Array(60).fill(1), 'application/octet-stream')
    // Duplicate digest does not double-count.
    registry.addBinary(new Uint8Array(60).fill(1), 'application/octet-stream')
    expect(() => registry.addBinary(new Uint8Array(60).fill(2), 'application/octet-stream')).toThrowError(DocxError)
    try {
      registry.addBinary(new Uint8Array(60).fill(3), 'application/octet-stream')
    } catch (error) {
      expect(error).toBeInstanceOf(DocxError)
      expect((error as DocxError).code).toBe('office_file_too_large')
    }
  })

  it('rejects oversized .rels and [Content_Types].xml parts before parsing', () => {
    const hugeComment = 'a'.repeat(4 * 1024 * 1024 + 100)
    const oversizedTypes = writeZip([
      { path: '[Content_Types].xml', data: `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><!--${hugeComment}--></Types>` },
      { path: '_rels/.rels', data: '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>' },
    ])
    expect(() => parseDocx(oversizedTypes)).toThrowError(DocxError)
    try {
      parseDocx(oversizedTypes)
    } catch (error) {
      expect((error as DocxError).code).toBe('office_file_too_large')
    }
  })

  it('sanitizes unnormalized Yjs attributes in exportHtml and exportDocx (preventing CSS and XML injection)', async () => {
    const hostile = emptyModel([
      paragraph({
        shading: 'red; background-image: url(https://evil.example/x)',
        textAlign: 'left; position: fixed',
        dir: 'rtl" onmouseover="alert(1)',
        borders: { top: { style: 'solid; evil: 1', width: 2, color: 'red; background:url(x)' } },
        markFormat: { color: 'blue; content: "pwn"' },
      }, text('Hello')),
      {
        type: 'table',
        attrs: { borders: { top: { style: 'single', width: 1, color: 'red; content: url(x)' } } },
        content: [{
          type: 'tableRow',
          content: [{
            type: 'tableCell',
            attrs: {
              backgroundColor: '#fff; background-image: url(evil)',
              verticalAlign: 'top; position: fixed',
              borders: { bottom: { style: 'single', width: 1, color: 'blue; evil: 1' } },
            },
            content: [paragraph({}, text('Cell'))],
          }],
        }],
      },
    ], {
      styles: {
        BadStyle: {
          id: 'BadStyle',
          name: 'BadStyle',
          type: 'paragraph',
          paragraph: { shading: '</style><script>alert(1)</script>' as never },
          run: { fontFamily: '</style><script>alert(1)</script>', color: 'red; </style><script>alert(1)</script>' },
        },
      },
      settings: {
        footnoteFormat: 'decimal"/><w:evil/><w:numFmt w:val="x' as never,
        endnoteFormat: 'upperLetter',
      },
    })

    const html = await exportHtml(hostile, { readAsset: () => null })
    expect(html).not.toContain('background-image')
    expect(html).not.toContain('position: fixed')
    expect(html).not.toContain('onmouseover')
    expect(html).not.toContain('<script>')
    expect(html).not.toContain('evil:')

    const { bytes } = await exportDocx(hostile, { readAsset: () => null })
    const zip = readZip(bytes)
    const settingsXml = zip.readText('word/settings.xml') ?? ''
    expect(settingsXml).not.toContain('<w:evil')
    expect(settingsXml).toContain('<w:endnotePr><w:numFmt w:val="upperLetter"/></w:endnotePr>')
    const docXml = zip.readText('word/document.xml') ?? ''
    expect(docXml).not.toContain('background-image')
  })

  it('parses JPEG SOF dimensions across 0xFF padding bytes and standalone markers', () => {
    // SOI, 0xFF padding + APP0 (length 4), standalone TEM (0x01), standalone RST0 (0xD0), SOF0 (width=320, height=240).
    const jpeg = Uint8Array.from([
      0xff, 0xd8,
      0xff, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00,
      0xff, 0x01,
      0xff, 0xd0,
      0xff, 0xff, 0xc0, 0x00, 0x0b, 0x08,
      0x00, 0xf0, // height = 240
      0x01, 0x40, // width = 320
      0x01, 0x01, 0x11, 0x00,
      0xff, 0xd9,
    ])
    expect(imageSize(jpeg, 'jpeg')).toEqual({ width: 320, height: 240 })

    // Zero-length segment does not loop infinitely.
    const malformed = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x00, 0xff, 0xd9])
    expect(imageSize(malformed, 'jpeg')).toBeNull()
  })

  it('reuses cached bundle parts across duplicate drawings and exports many comments without O(N^2) spreads', async () => {
    const bundle = writeZip([
      {
        path: 'manifest.json',
        data: JSON.stringify({
          version: 1,
          relationships: [{ id: 'rId1', type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart', target: 'word/charts/chart1.xml', external: false }],
          parts: [{ path: 'word/charts/chart1.xml', contentType: 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml', relationships: [] }],
        }),
      },
      { path: 'parts/word/charts/chart1.xml', data: '<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"/>' },
    ])
    const sha = sha256Hex(bundle)
    const drawingNode: DocumentJSON = {
      type: 'preservedInline',
      attrs: {
        kind: 'chart',
        xml: '<w:drawing xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><wp:inline><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart r:id="rId1"/></a:graphicData></a:graphic></wp:inline></w:drawing>',
        parts: { [OOXML_BUNDLE_PART]: sha },
      },
    }
    const comments = Array.from({ length: 300 }, (_, i) => ({
      id: `thread-${i}`,
      parentId: null,
      author: 'Ada',
      authorId: null,
      initials: 'A',
      text: `Note ${i}`,
      createdAt: '2026-12-01T00:00:00.000Z',
      editedAt: null,
      resolved: false,
      resolvedBy: null,
      resolvedAt: null,
      quote: 'x',
    }))
    const body: DocumentJSON[] = [
      paragraph({}, drawingNode, drawingNode, drawingNode),
      ...comments.map((comment) => paragraph({}, text('x', [{ type: 'comment', attrs: { threadId: comment.id } }]))),
    ]
    const { bytes } = await exportDocx(emptyModel(body, { comments }), { readAsset: (digest) => digest === sha ? bundle : null })
    const zip = readZip(bytes)
    // Only one copy of the bundled chart part is added to the exported package.
    expect(zip.entries.filter((entry) => entry.path.endsWith('charts/chart1.xml'))).toHaveLength(1)
    expect(parseDocx(bytes).model.comments).toHaveLength(300)
  })
})

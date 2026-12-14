import { Document, Packer, Paragraph, TextRun } from 'docx'
import { describe, expect, it } from 'vitest'
import {
  contentTypeOf,
  findMainPart,
  isRelationshipType,
  parseContentTypes,
  parseRelationships,
  REL_TYPES,
  relationshipsPartFor,
  relationshipTypeName,
  relativeRelationshipTarget,
  resolveRelationshipTarget,
  serializeContentTypes,
  serializeRelationships,
  type Relationship,
} from './opc.js'
import { identifyOfficePackage } from './package.js'
import { readZip, writeZip } from './zip.js'

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="XML" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.ms-excel.sheet.macroEnabled.main+xml"/>
</Types>`

const PACKAGE_RELS = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com/?a=1&amp;b=2" TargetMode="External"/>
  <Relationship Id="broken" Type="x"/>
</Relationships>`

describe('relationships', () => {
  it('finds the relationships part of a part', () => {
    expect(relationshipsPartFor('')).toBe('_rels/.rels')
    expect(relationshipsPartFor('word/document.xml')).toBe('word/_rels/document.xml.rels')
    expect(relationshipsPartFor('ppt/slides/slide1.xml')).toBe('ppt/slides/_rels/slide1.xml.rels')
  })

  it('parses and serializes relationships', () => {
    const relationships = parseRelationships(PACKAGE_RELS)
    expect(relationships).toEqual([
      { id: 'rId1', type: REL_TYPES.officeDocument, target: 'xl/workbook.xml', targetMode: 'Internal' },
      { id: 'rId2', type: REL_TYPES.hyperlink, target: 'https://example.com/?a=1&b=2', targetMode: 'External' },
    ])
    expect(parseRelationships(serializeRelationships(relationships))).toEqual(relationships)
    expect(parseRelationships('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>')).toEqual([])
    const single: Relationship[] = [{ id: 'rId9', type: REL_TYPES.image, target: 'media/a b.png', targetMode: 'Internal' }]
    expect(parseRelationships(serializeRelationships(single))).toEqual(single)
  })

  it('matches transitional and strict relationship types', () => {
    expect(isRelationshipType(REL_TYPES.officeDocument, 'officeDocument')).toBe(true)
    expect(isRelationshipType('http://purl.oclc.org/ooxml/officeDocument/relationships/officeDocument', 'officeDocument')).toBe(true)
    expect(isRelationshipType(REL_TYPES.image, 'officeDocument')).toBe(false)
    expect(relationshipTypeName(REL_TYPES.slideLayout)).toBe('slideLayout')
    expect(relationshipTypeName('urn:other')).toBe('urn:other')
  })

  it('resolves targets inside the package only', () => {
    expect(resolveRelationshipTarget('word/document.xml', 'media/image1.png')).toBe('word/media/image1.png')
    expect(resolveRelationshipTarget('ppt/slides/slide1.xml', '../slideLayouts/slideLayout2.xml')).toBe('ppt/slideLayouts/slideLayout2.xml')
    expect(resolveRelationshipTarget('ppt/slides/slide1.xml', '/ppt/media/image%201.png')).toBe('ppt/media/image 1.png')
    expect(resolveRelationshipTarget('', 'word/document.xml')).toBe('word/document.xml')
    expect(resolveRelationshipTarget('word/document.xml', './styles.xml')).toBe('word/styles.xml')
    for (const target of ['../../etc/passwd', '../../../x', 'file:///etc/passwd', 'https://example.com', '%E0%A4%A', 'a\\b', '']) {
      expect(resolveRelationshipTarget('word/document.xml', target), target).toBeNull()
    }
  })

  it('writes relative targets', () => {
    expect(relativeRelationshipTarget('word/document.xml', 'word/media/image1.png')).toBe('media/image1.png')
    expect(relativeRelationshipTarget('ppt/slides/slide1.xml', 'ppt/slideLayouts/slideLayout1.xml')).toBe('../slideLayouts/slideLayout1.xml')
    expect(relativeRelationshipTarget('', 'xl/workbook.xml')).toBe('xl/workbook.xml')
    expect(relativeRelationshipTarget('word/document.xml', 'word/media/a b.png')).toBe('media/a%20b.png')
    for (const [from, to] of [['ppt/slides/slide1.xml', 'ppt/media/x.png'], ['word/document.xml', 'customXml/item1.xml']]) {
      expect(resolveRelationshipTarget(from!, relativeRelationshipTarget(from!, to!))).toBe(to)
    }
  })
})

describe('content types', () => {
  it('looks up overrides, then defaults, case-insensitively', () => {
    const types = parseContentTypes(CONTENT_TYPES)
    expect(contentTypeOf(types, '/xl/workbook.xml')).toBe('application/vnd.ms-excel.sheet.macroEnabled.main+xml')
    expect(contentTypeOf(types, 'xl/media/image1.PNG')).toBe('image/png')
    expect(contentTypeOf(types, 'xl/styles.xml')).toBe('application/xml')
    expect(contentTypeOf(types, 'xl/noextension')).toBeNull()
    expect(contentTypeOf(types, 'dir.v2/file')).toBeNull()
    expect(parseContentTypes(serializeContentTypes(types))).toEqual(types)
  })
})

describe('packages', () => {
  it('identifies a package by its main part, not its name', () => {
    const zip = readZip(writeZip([
      { path: '[Content_Types].xml', data: CONTENT_TYPES },
      { path: '_rels/.rels', data: PACKAGE_RELS },
      { path: 'xl/workbook.xml', data: '<workbook/>' },
    ]))
    expect(findMainPart(zip)).toEqual({ path: 'xl/workbook.xml', contentType: 'application/vnd.ms-excel.sheet.macroEnabled.main+xml' })
    expect(identifyOfficePackage(zip)).toEqual({ kind: 'spreadsheet', macroEnabled: true, template: false, slideshow: false, mainPart: 'xl/workbook.xml' })
  })

  it('returns null for zips that are not Office documents', () => {
    expect(identifyOfficePackage(readZip(writeZip([{ path: 'a.txt', data: 'x' }])))).toBeNull()
    const missingMain = readZip(writeZip([{ path: '_rels/.rels', data: PACKAGE_RELS }]))
    expect(findMainPart(missingMain)).toBeNull()
  })

  it('reads a document written by the docx library', async () => {
    const document = new Document({ sections: [{ children: [new Paragraph({ children: [new TextRun('Hello from docx')] })] }] })
    const bytes = new Uint8Array(await Packer.toArrayBuffer(document))
    const zip = readZip(bytes)
    expect(identifyOfficePackage(zip)).toMatchObject({ kind: 'document', macroEnabled: false, mainPart: 'word/document.xml' })
    expect(zip.readText('word/document.xml')).toContain('Hello from docx')
  })
})

import { describe, expect, it } from 'vitest'
import { applyTint, DEFAULT_COLOR_CONTEXT, spreadsheetColor } from './colors.js'
import { formulaFromFile, formulaFunctions, formulaToFile, hasExternalReference, parseStructuredSpecifier } from './formula-text.js'
import { imageSize, sniffImageType } from './images.js'
import { builtinNumberFormat, builtinNumberFormatId } from './numfmt.js'
import { columnWidthToPixels, pixelsToColumnWidth } from './read-sheet.js'
import { parseXmlTree, XmlScanner } from './xml.js'

describe('formula text', () => {
  it.each([
    ['_xlfn.XLOOKUP(A1,B:B,C:C)', 'XLOOKUP(A1,B:B,C:C)'],
    ['_xlfn._xlws.SORT(_xlfn.UNIQUE(A1:A9))', 'SORT(UNIQUE(A1:A9))'],
    ['SUM(_xlfn.ANCHORARRAY(B2))', 'SUM(B2#)'],
    ['SUM(_xlfn.ANCHORARRAY($B$2))', 'SUM($B$2#)'],
    ["COUNT(_xlfn.ANCHORARRAY('Q1 data'!C3))", "COUNT('Q1 data'!C3#)"],
    ['_xlfn.SINGLE(A1)', '@A1'],
    ['_xlfn.SINGLE($A$1:$B$2)+1', '@($A$1:$B$2)+1'],
    ['_xlfn.LET(_xlpm.x,2,_xlpm.x*3)', 'LET(x,2,x*3)'],
    ['"_xlfn.NOT"&A1', '"_xlfn.NOT"&A1'],
    ["'My _xlfn. sheet'!A1", "'My _xlfn. sheet'!A1"],
  ])('reads %s as %s and writes it back', (file, model) => {
    expect(formulaFromFile(file)).toBe(model)
    expect(formulaToFile(model)).toBe(file)
  })

  it('adds prefixes Excel needs and leaves older functions alone', () => {
    expect(formulaToFile('IFS(A1>1,"a",TRUE,"b")&CONCAT(B1,C1)&SUM(D1:D3)')).toBe('_xlfn.IFS(A1>1,"a",TRUE,"b")&_xlfn.CONCAT(B1,C1)&SUM(D1:D3)')
    expect(formulaToFile('FILTER(A1:A9,B1:B9>0)')).toBe('_xlfn._xlws.FILTER(A1:A9,B1:B9>0)')
    expect(formulaToFile('@$A$1:$B$2+1')).toBe('_xlfn.SINGLE($A$1:$B$2)+1')
    expect(formulaToFile('@Sheet2!A1:B2')).toBe('_xlfn.SINGLE(Sheet2!A1:B2)')
    expect(formulaToFile("@'My sheet'!$A1")).toBe("_xlfn.SINGLE('My sheet'!$A1)")
    expect(formulaToFile('@Total*2')).toBe('_xlfn.SINGLE(Total)*2')
  })

  it('lists functions and finds references to other workbooks', () => {
    expect(formulaFunctions('IF(SUM(A1:A2)>0,"SUM(",Sheet1!B1)')).toEqual(['IF', 'SUM'])
    expect(hasExternalReference('[1]Sheet1!A1*2')).toBe(true)
    expect(hasExternalReference('Sales[Amount]')).toBe(false)
    expect(hasExternalReference('"[1]"&A1')).toBe(false)
  })

  it('parses structured reference specifiers', () => {
    expect(parseStructuredSpecifier('[Amount]')).toEqual({ items: [], columns: ['Amount', 'Amount'] })
    expect(parseStructuredSpecifier('[[#Headers],[Item]:[Amount]]')).toEqual({ items: ['#Headers'], columns: ['Item', 'Amount'] })
    expect(parseStructuredSpecifier('[@Amount]')).toEqual({ items: ['#This Row'], columns: ['Amount', 'Amount'] })
    expect(parseStructuredSpecifier('[#Totals]')).toEqual({ items: ['#Totals'] })
    expect(formulaToFile(formulaFromFile('_xlfn.SINGLE(A1:A3)'))).toBe('_xlfn.SINGLE(A1:A3)')
  })
})

describe('colours', () => {
  it('applies Excel tints and resolves theme and indexed colours', () => {
    // Within a step per channel of what Excel's palette shows ("Lighter 80%", "Darker 25%", ...).
    const near = (actual: string, expected: string) => [1, 3, 5].every((at) =>
      Math.abs(Number.parseInt(actual.slice(at, at + 2), 16) - Number.parseInt(expected.slice(at, at + 2), 16)) <= 2)
    expect(applyTint('#4472C4', 0)).toBe('#4472C4')
    expect(near(applyTint('#4472C4', 0.7999816888943144), '#D9E1F2')).toBe(true)
    expect(near(applyTint('#4472C4', 0.3999755851924192), '#8EA9DB')).toBe(true)
    expect(near(applyTint('#ED7D31', -0.249977111117893), '#C65911')).toBe(true)
    expect(applyTint('#4472C4', -0.249977111117893)).toBe('#2F5597')
    expect(applyTint('#FFFFFF', -0.149998474074526)).toBe('#D9D9D9')
    const color = (xml: string) => spreadsheetColor(parseXmlTree(xml), DEFAULT_COLOR_CONTEXT)
    expect(color('<color rgb="FFFF0000"/>')).toBe('#FF0000')
    expect(color('<color theme="1"/>')).toBe('#000000')
    expect(color('<color theme="0"/>')).toBe('#FFFFFF')
    expect(color('<color indexed="10"/>')).toBe('#FF0000')
    expect(color('<color auto="1"/>')).toBeUndefined()
  })
})

describe('units and formats', () => {
  it('converts column widths both ways like Excel (Calibri 11, 7px digits)', () => {
    expect(columnWidthToPixels(9.140625)).toBe(64)
    expect(columnWidthToPixels(18)).toBe(126)
    for (const px of [20, 64, 100, 131, 300]) expect(columnWidthToPixels(pixelsToColumnWidth(px))).toBe(px)
  })

  it('knows the built-in number formats', () => {
    expect(builtinNumberFormat(14)).toBe('m/d/yyyy')
    expect(builtinNumberFormat(10)).toBe('0.00%')
    expect(builtinNumberFormat(999)).toBeUndefined()
    expect(builtinNumberFormatId('0.00%')).toBe(10)
    expect(builtinNumberFormatId('0.000')).toBeUndefined()
  })

  it('sniffs images and reads their sizes', () => {
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 120, 0, 0, 0, 60])
    expect(sniffImageType(png)).toBe('image/png')
    expect(imageSize(png, 'image/png')).toEqual({ width: 120, height: 60 })
    expect(sniffImageType(new Uint8Array([1, 2, 3]), 'emf')).toBe('image/x-emf')
  })
})

describe('xml scanner', () => {
  it('names elements by namespace whatever their prefix', () => {
    const root = parseXmlTree('<x:worksheet xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:rel="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><x:drawing rel:id="rId1"/></x:worksheet>')
    expect(root.name).toBe('worksheet')
    expect(root.children[0]).toMatchObject({ name: 'drawing', attrs: { 'r:id': 'rId1' } })
  })

  it('decodes entities and keeps text', () => {
    const root = parseXmlTree('<t xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">a &amp; b &#x41;&#66;</t>')
    expect(root.text).toBe('a & b AB')
  })

  it('refuses a DOCTYPE', () => {
    expect(() => parseXmlTree('<!DOCTYPE x [<!ENTITY e "boom">]><x>&e;</x>')).toThrow()
    expect(() => new XmlScanner('<?xml version="1.0"?><!DOCTYPE x><x/>').next()).toThrow()
  })
})

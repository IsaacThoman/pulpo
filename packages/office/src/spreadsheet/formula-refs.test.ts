import { describe, expect, it } from 'vitest'
import {
  findReferences,
  formulaReferencesSheet,
  removeSheetFromFormula,
  renameSheetInFormula,
  shiftFormula,
  translateFormula,
  type StructuralEdit,
} from './formula-refs.js'

const refs = (formula: string) => findReferences(formula).map((ref) => formula.slice(ref.start, ref.end))
const rows = (index: number, count: number, sheet = 'Sheet1'): StructuralEdit => ({ sheet, axis: 'row', index, count })
const cols = (index: number, count: number, sheet = 'Sheet1'): StructuralEdit => ({ sheet, axis: 'column', index, count })

describe('findReferences', () => {
  it('finds cells, ranges, whole rows and columns, with and without $', () => {
    expect(refs('SUM(A1:B2)+C3*$D$4-E$5+$F6')).toEqual(['A1:B2', 'C3', '$D$4', 'E$5', '$F6'])
    expect(refs('SUM(A:A)+COUNT($B:$D)+SUM(2:3)+SUM($4:$4)')).toEqual(['A:A', '$B:$D', '2:3', '$4:$4'])
    expect(refs('xfd1048576+XFE1+A1048577')).toEqual(['xfd1048576'])
  })

  it('reads sheet prefixes, quoted names with escaped quotes, and unicode names', () => {
    const found = findReferences("Data!A1+'Q1 ''24'!B2:C3+Données!D4+'2024'!E5")
    expect(found.map((ref) => ref.sheet)).toEqual(['Data', "Q1 '24", 'Données', '2024'])
    expect(found.map((ref) => ref.area.kind)).toEqual(['cell', 'range', 'cell', 'cell'])
  })

  it('skips strings, functions that look like cells, names, errors, numbers, and booleans', () => {
    expect(refs('"A1"&LOG10(B2)&ATAN2(1,2)&"say ""C3"""')).toEqual(['B2'])
    expect(refs('Revenue*TaxRate+TRUE+FALSE+1.5E+3+#REF!+#N/A')).toEqual([])
    expect(refs('IF(ISNA(A1),#N/A,A1)')).toEqual(['A1', 'A1'])
    expect(refs('2A1')).toEqual([])
  })

  it('skips array constants, structured references, external and 3-D references', () => {
    expect(refs('SUM({1,2;3,4})+A1')).toEqual(['A1'])
    expect(refs('SUM(Table1[Amount])+T1[Col]+B1')).toEqual(['B1'])
    expect(refs("[1]Sheet1!A1+'[Book.xlsx]Other'!B2+C3")).toEqual(['C3'])
    expect(refs("SUM(Sheet1:Sheet3!A1)+SUM('Jan:Mar'!B2)+D4")).toEqual(['D4'])
  })

  it('reads spill references and keeps them distinct from errors', () => {
    const [spill] = findReferences('SUM(A1#)')
    expect(spill?.area.spill).toBe(true)
    expect(refs('A1#+B1')).toEqual(['A1#', 'B1'])
  })
})

describe('shiftFormula', () => {
  it('moves references at or after an inserted row, absolute or not', () => {
    expect(shiftFormula('A1+A2+$A$3+A$10', 'Sheet1', rows(1, 2))).toBe('A1+A4+$A$5+A$12')
  })

  it('grows ranges that span the insertion and leaves those above alone', () => {
    expect(shiftFormula('SUM(A1:A10)+SUM(A1:A1)+SUM(B2:B5)', 'Sheet1', rows(1, 1))).toBe('SUM(A1:A11)+SUM(A1:A1)+SUM(B3:B6)')
    // Inserting right below a range does not grow it (Excel).
    expect(shiftFormula('SUM(A1:A3)', 'Sheet1', rows(3, 1))).toBe('SUM(A1:A3)')
  })

  it('shrinks ranges and turns deleted cells into #REF!', () => {
    expect(shiftFormula('A1+A2+A3+A4', 'Sheet1', rows(1, -2))).toBe('A1+#REF!+#REF!+A2')
    expect(shiftFormula('SUM(A1:A5)+SUM(A2:A3)+SUM(A3:A9)', 'Sheet1', rows(1, -2))).toBe('SUM(A1:A3)+SUM(#REF!)+SUM(A2:A7)')
  })

  it('only touches references into the edited sheet', () => {
    expect(shiftFormula('A5+Other!A5+sheet1!A5', 'Sheet1', rows(0, 1))).toBe('A6+Other!A5+sheet1!A6')
    expect(shiftFormula('A5+Sheet1!A5', 'Other', rows(0, 1))).toBe('A5+Sheet1!A6')
    expect(shiftFormula("'Q1 data'!B2", 'Sheet1', cols(0, 1, 'Q1 data'))).toBe("'Q1 data'!C2")
    expect(shiftFormula('Data!B2', 'Sheet1', cols(1, -1, 'Data'))).toBe('Data!#REF!')
  })

  it('handles whole rows and columns on the right axis only', () => {
    expect(shiftFormula('SUM(A:B)+SUM(3:4)', 'Sheet1', rows(0, 1))).toBe('SUM(A:B)+SUM(4:5)')
    expect(shiftFormula('SUM(A:B)+SUM(3:4)', 'Sheet1', cols(0, 1))).toBe('SUM(B:C)+SUM(3:4)')
    expect(shiftFormula('SUM(B:B)', 'Sheet1', cols(1, -1))).toBe('SUM(#REF!)')
  })

  it('keeps untouched text exactly, including case and spacing', () => {
    expect(shiftFormula('sum( a1 , "B9" )', 'Sheet1', rows(5, 1))).toBe('sum( a1 , "B9" )')
    expect(shiftFormula('sum( a9 , "B9" )', 'Sheet1', rows(5, 1))).toBe('sum( A10 , "B9" )')
  })

  it('pushes references off the grid to #REF! and clamps ranges at its edge', () => {
    expect(shiftFormula('A1048576', 'Sheet1', rows(0, 1))).toBe('#REF!')
    expect(shiftFormula('SUM(A2:A1048576)', 'Sheet1', rows(0, 1))).toBe('SUM(A3:A1048576)')
  })

  it('keeps spill markers', () => {
    expect(shiftFormula('SUM(B2#)', 'Sheet1', rows(0, 1))).toBe('SUM(B3#)')
  })
})

describe('translateFormula', () => {
  it('moves relative references and keeps absolute ones (copy semantics)', () => {
    expect(translateFormula('A1*$B$1+C$1+$D1', 2, 1)).toBe('B3*$B$1+D$1+$D3')
    expect(translateFormula('SUM(A:A)', 5, 1)).toBe('SUM(B:B)')
    expect(translateFormula('A1', -1, 0)).toBe('#REF!')
    expect(translateFormula('Other!A1+A1', 1, 0)).toBe('Other!A2+A2')
  })
})

describe('sheet renames and deletions', () => {
  it('renames prefixes case-insensitively and quotes when needed', () => {
    expect(renameSheetInFormula('Data!A1+data!B2+Other!C3', 'Data', 'Q1 data')).toBe("'Q1 data'!A1+'Q1 data'!B2+Other!C3")
    expect(renameSheetInFormula("'Q1 data'!A1", 'Q1 data', 'Summary')).toBe('Summary!A1')
    expect(renameSheetInFormula('A1+B2', 'Data', 'X')).toBe('A1+B2')
  })

  it('turns references to a deleted sheet into #REF!', () => {
    expect(removeSheetFromFormula('Data!A1+B2+SUM(Data!C1:C9)', 'Data')).toBe('#REF!+B2+SUM(#REF!)')
  })

  it('tells whether a formula refers to a sheet', () => {
    expect(formulaReferencesSheet('Data!A1', 'data')).toBe(true)
    expect(formulaReferencesSheet('A1', 'Data', 'Data')).toBe(true)
    expect(formulaReferencesSheet('A1', 'Data', 'Other')).toBe(false)
  })
})

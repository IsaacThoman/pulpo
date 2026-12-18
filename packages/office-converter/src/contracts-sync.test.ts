import { describe, expect, it } from 'vitest'
import { EDITABLE_TARGET, INPUT_FORMATS, supportsConversion, type InputExtension } from './formats.js'

/**
 * Pulpo decides what to offer from @pulpo/contracts (`DOC_IMPORT_EXTENSIONS`, `needsConverter`):
 * every file it sends here must be one this service converts. The built contracts are loaded at
 * run time, so the image's own test stage, which has no contracts package, skips this.
 */
const contracts = await import('@pulpo/contracts/doc-kinds').catch(() => null) as null | {
  DOC_IMPORT_EXTENSIONS: readonly string[]
  importFormatForName: (name: string) => { kind: 'document' | 'spreadsheet' | 'presentation'; needsConverter: boolean; delimited: boolean } | null
}

const FAMILY = { document: 'text', spreadsheet: 'spreadsheet', presentation: 'presentation' } as const

describe.skipIf(!contracts)('agreement with @pulpo/contracts', () => {
  it('converts every importable upload to its kind and previews it as PDF and PNG', () => {
    for (const extension of contracts!.DOC_IMPORT_EXTENSIONS) {
      const format = contracts!.importFormatForName(`file${extension}`)!
      const from = extension.slice(1)
      // Delimited text is imported by Pulpo itself and previewed as text.
      if (format.delimited) {
        expect(supportsConversion(from, 'pdf'), extension).toBe(false)
        continue
      }
      expect(Object.hasOwn(INPUT_FORMATS, from), extension).toBe(true)
      const family = INPUT_FORMATS[from as InputExtension].family
      expect(family, extension).toBe(FAMILY[format.kind])
      expect(supportsConversion(from, 'pdf'), extension).toBe(true)
      expect(supportsConversion(from, 'png'), extension).toBe(true)
      const target = EDITABLE_TARGET[FAMILY[format.kind]]
      if (format.needsConverter) expect(supportsConversion(from, target), `${extension} -> ${target}`).toBe(true)
    }
  })
})

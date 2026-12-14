/**
 * Built-in number formats: SpreadsheetML refers to these by id without writing their codes. The
 * codes are Excel's (en-US) as it displays them, so a cell formatted `14` reads as `m/d/yyyy`.
 */
export const BUILTIN_NUMBER_FORMATS: ReadonlyMap<number, string> = new Map([
  [0, 'General'],
  [1, '0'],
  [2, '0.00'],
  [3, '#,##0'],
  [4, '#,##0.00'],
  [5, '"$"#,##0_);\\("$"#,##0\\)'],
  [6, '"$"#,##0_);[Red]\\("$"#,##0\\)'],
  [7, '"$"#,##0.00_);\\("$"#,##0.00\\)'],
  [8, '"$"#,##0.00_);[Red]\\("$"#,##0.00\\)'],
  [9, '0%'],
  [10, '0.00%'],
  [11, '0.00E+00'],
  [12, '# ?/?'],
  [13, '# ??/??'],
  [14, 'm/d/yyyy'],
  [15, 'd-mmm-yy'],
  [16, 'd-mmm'],
  [17, 'mmm-yy'],
  [18, 'h:mm AM/PM'],
  [19, 'h:mm:ss AM/PM'],
  [20, 'h:mm'],
  [21, 'h:mm:ss'],
  [22, 'm/d/yyyy h:mm'],
  [37, '#,##0 ;(#,##0)'],
  [38, '#,##0 ;[Red](#,##0)'],
  [39, '#,##0.00;(#,##0.00)'],
  [40, '#,##0.00;[Red](#,##0.00)'],
  [41, '_(* #,##0_);_(* \\(#,##0\\);_(* "-"_);_(@_)'],
  [42, '_("$"* #,##0_);_("$"* \\(#,##0\\);_("$"* "-"_);_(@_)'],
  [43, '_(* #,##0.00_);_(* \\(#,##0.00\\);_(* "-"??_);_(@_)'],
  [44, '_("$"* #,##0.00_);_("$"* \\(#,##0.00\\);_("$"* "-"??_);_(@_)'],
  [45, 'mm:ss'],
  [46, '[h]:mm:ss'],
  [47, 'mmss.0'],
  [48, '##0.0E+0'],
  [49, '@'],
])

/**
 * Ids Excel reserves for locale-specific formats (East Asian dates and the like). Files from those
 * locales use them without codes; they read as a plain date, which is the closest neutral format.
 */
const LOCALE_DATE_IDS = new Set([27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 50, 51, 52, 53, 54, 55, 56, 57, 58])

/** The code of a built-in format id, or undefined for an id that is not built in. */
export function builtinNumberFormat(id: number): string | undefined {
  return BUILTIN_NUMBER_FORMATS.get(id) ?? (LOCALE_DATE_IDS.has(id) ? 'm/d/yyyy' : undefined)
}

const BUILTIN_IDS: ReadonlyMap<string, number> = new Map([...BUILTIN_NUMBER_FORMATS].map(([id, code]) => [code, id]))

/** The built-in id for a format code, or undefined when it needs a custom `numFmt`. */
export function builtinNumberFormatId(code: string): number | undefined {
  return BUILTIN_IDS.get(code)
}

/** First id SpreadsheetML leaves for custom formats. */
export const FIRST_CUSTOM_NUMBER_FORMAT_ID = 164

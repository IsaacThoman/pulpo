/**
 * What an import changes or cannot keep, counted while reading and reported once per kind (the
 * import dialog shows one line each). Codes beyond the shared ones in `@pulpo/contracts`
 * (`OFFICE_IMPORT_ISSUE_CODES`) come with an English message clients can show as is.
 */
export interface ImportIssue {
  code: string
  message: string
  count?: number
}

interface IssueKind {
  severity: 'warning' | 'unsupported'
  /** English wording for `count` occurrences. */
  message: (count: number) => string
}

/** Wording for one and for many. */
const say = (one: string, many: (count: number) => string) => (count: number) => count === 1 ? one : many(count)

/** Every issue the spreadsheet import reports, with its wording. */
export const XLSX_IMPORT_ISSUES = {
  macros_removed: { severity: 'warning', message: () => 'Macros in this file will be removed' },
  external_links: { severity: 'warning', message: say('A formula that refers to another workbook keeps its last value', (n) => `${n} formulas that refer to other workbooks keep their last values`) },
  tables: { severity: 'warning', message: say('A table becomes an ordinary range; formulas that use its name are rewritten as cell references', (n) => `${n} tables become ordinary ranges; formulas that use their names are rewritten as cell references`) },
  data_tables: { severity: 'warning', message: say('A what-if data table keeps its last values', (n) => `${n} what-if data tables keep their last values`) },
  three_d_charts: { severity: 'warning', message: say('A 3-D chart is shown flat', (n) => `${n} 3-D charts are shown flat`) },
  chart_types: { severity: 'warning', message: say("A chart of a kind Pulpo can't edit yet is shown as the closest kind", (n) => `${n} charts of kinds Pulpo can't edit yet are shown as the closest kind`) },
  metafile_images: { severity: 'warning', message: say('A picture in Windows metafile format may not show in every browser', (n) => `${n} pictures in Windows metafile format may not show in every browser`) },
  pivot_tables: { severity: 'unsupported', message: say('A pivot table becomes plain values', (n) => `${n} pivot tables become plain values`) },
  shapes: { severity: 'unsupported', message: say('A shape or text box is removed', (n) => `${n} shapes and text boxes are removed`) },
  modern_charts: { severity: 'unsupported', message: say('A chart of a newer kind (waterfall, treemap, histogram, …) is removed', (n) => `${n} charts of newer kinds (waterfall, treemap, histogram, …) are removed`) },
  chart_sheets: { severity: 'unsupported', message: say('A chart sheet is removed', (n) => `${n} chart sheets are removed`) },
  sparklines: { severity: 'unsupported', message: say('A group of sparklines is removed', (n) => `${n} groups of sparklines are removed`) },
  slicers: { severity: 'unsupported', message: say('A slicer or timeline is removed', (n) => `${n} slicers and timelines are removed`) },
  form_controls: { severity: 'unsupported', message: say('A form control is removed', (n) => `${n} form controls are removed`) },
  embedded_objects: { severity: 'unsupported', message: say('An embedded object is removed', (n) => `${n} embedded objects are removed`) },
  linked_images: { severity: 'unsupported', message: say('A linked picture is removed', (n) => `${n} linked pictures are removed`) },
  print_headers: { severity: 'unsupported', message: () => 'Print headers and footers are removed' },
} satisfies Record<string, IssueKind>

export type XlsxIssueCode = keyof typeof XLSX_IMPORT_ISSUES

export class ImportIssues {
  private readonly counts = new Map<XlsxIssueCode, number>()

  add(code: XlsxIssueCode, count = 1): void {
    if (count > 0) this.counts.set(code, (this.counts.get(code) ?? 0) + count)
  }

  has(code: XlsxIssueCode): boolean {
    return this.counts.has(code)
  }

  private list(severity: IssueKind['severity']): ImportIssue[] {
    return [...this.counts].flatMap(([code, count]) => {
      const kind: IssueKind = XLSX_IMPORT_ISSUES[code]
      return kind.severity === severity ? [{ code, message: kind.message(count), count }] : []
    })
  }

  get warnings(): ImportIssue[] {
    return this.list('warning')
  }

  get unsupported(): ImportIssue[] {
    return this.list('unsupported')
  }
}

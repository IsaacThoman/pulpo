# `.docx` fixtures

These are small Word files for the DOCX codec's tests. They cover:

- `src/document/docx/roundtrip.test.ts`: import → export → import, and the Yjs round trip
- `src/document/docx/export.test.ts`
- the server codec and Postgres tests (`apps/server/src/files/office/`)
- the manual visual comparison: `node packages/office/scripts/docx-visual-compare.mjs --out <dir> packages/office/test-fixtures/docx`

## Generated (`01`–`08`)

`packages/office/scripts/docx-fixtures.py` writes these with python-docx (MIT). Where python-docx has no API, it adds raw OOXML. Images are drawn with Pillow. The text is lorem ipsum. Regenerate them with `python docx-fixtures.py <outdir>`; this needs `python-docx` and `Pillow`.

| File | Covers |
| --- | --- |
| `01-text-formatting.docx` | Run formatting, highlights, alignment, spacing, indents, tab stops, a hyperlink, line breaks |
| `02-lists.docx` | Bullets, numbering, multi-level and legal-style lists |
| `03-tables.docx` | Merged cells, shading, table styles, a repeated header row, a nested table, a table crossing pages |
| `04-images.docx` | Inline and floating (square-wrapped) pictures |
| `05-headers-footers-sections.docx` | First-page and default headers and footers, PAGE fields, landscape section |
| `06-footnotes-comments-tracked.docx` | Footnotes, comments with ranges, insertions, deletions, a formatting change |
| `07-columns-toc-sections.docx` | Equal and unequal columns, a TOC field, section breaks |
| `08-long-report.docx` | A multi-page report: TOC, headings, tables, a picture |

## Apache POI test data (`poi-*`)

These come from the [Apache POI](https://poi.apache.org/) test corpus (`test-data/document/` in <https://github.com/apache/poi>). They are licensed under the Apache License 2.0, and are renamed here with a `poi-` prefix.

| File | Original | Covers |
| --- | --- | --- |
| `poi-ComplexNumberedLists.docx` | `ComplexNumberedLists.docx` | Nested and restarted numbering |
| `poi-DiffFirstPageHeadFoot.docx` | `DiffFirstPageHeadFoot.docx` | Different first-page header and footer |
| `poi-delins.docx` | `delins.docx` | Many tracked insertions and deletions, by several authors |
| `poi-footnotes.docx` | `footnotes.docx` | Footnotes |
| `poi-rtl.docx` | `rtl.docx` | Right-to-left Arabic text, hyperlinks |
| `poi-shapes-with-text.docx` | `shapes-with-text.docx` | Shapes, text boxes and groups (`mc:AlternateContent` with VML fallbacks), kept as preserved objects |

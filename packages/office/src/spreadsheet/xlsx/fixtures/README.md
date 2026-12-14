# xlsx codec fixtures

Synthetic workbooks for the codec's tests. Nothing here comes from a third party; every file is
made by the scripts and tools below, so the set can be rebuilt at any time.

| File | Made by | What it covers |
| --- | --- | --- |
| `styles.xlsx` | `make_fixtures.py` (openpyxl 3.1.5) | fonts, solid/pattern/gradient fills, theme colours with tints, borders, number formats (custom and built-in), alignment and rotation, cell protection, merges, sizes, hidden rows and columns, frozen panes, zoom, tab colours, hidden sheets |
| `formulas.xlsx` | `make_fixtures.py` | 30 formulas across sheets, `_xlfn.` functions, CSE array formulas, defined names (workbook and sheet scope) |
| `features.xlsx` | `make_fixtures.py` | conditional formatting of each common kind, data validation of each kind, an auto-filter, notes, external and internal links, rich text, seven charts (column, stacked bar, line, area, pie, doughnut, scatter), two pictures, sheet and workbook protection |
| `formulas-lo.xlsx` | `formulas.xlsx` re-saved by LibreOffice 26.8 | a second producer: shared formulas, cached values, LibreOffice's styles |
| `features-lo.xlsx` | `features.xlsx` re-saved by LibreOffice 26.8 | LibreOffice's charts, comments (VML), validations, and conditional formats |

Packages shaped like Excel 365's output (shared formulas, dynamic arrays with `metadata.xml`,
tables and structured references, threaded comments with persons, external links, pivot tables,
`chartex` charts, shapes) are built in `xlsx.test.ts` itself, part by part.

## Rebuilding

```sh
python -I make_fixtures.py .
soffice -env:UserInstallation=file:///tmp/lo-fixtures --headless --calc \
  --convert-to 'xlsx:Calc Office Open XML' --outdir lo formulas.xlsx features.xlsx
mv lo/formulas.xlsx formulas-lo.xlsx && mv lo/features.xlsx features-lo.xlsx && rmdir lo
```

`read_openpyxl.py` is the reader `xlsx.interop.test.ts` runs when `PULPO_OFFICE_PYTHON` is set.

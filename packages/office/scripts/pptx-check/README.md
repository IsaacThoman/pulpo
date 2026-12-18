# PPTX writer checks (manual, not CI)

Checks that the `.pptx` writer's output opens in other apps. Run them after changing
`src/presentation/pptx/write*.ts`. Keep the output outside the repository.

```sh
OUT=/tmp/pptx-check            # any scratch directory
npx tsx packages/office/scripts/pptx-check/roundtrip.ts packages/office/fixtures/pptx $OUT
python -I packages/office/scripts/pptx-check/python-pptx-read.py $OUT        # needs python-pptx

# PowerPoint (macOS): open each export and the original, save both as PDF, compare them.
for f in $OUT/*.pptx; do packages/office/scripts/pptx-check/powerpoint-open.sh $f $OUT/pdf; done
python -I packages/office/scripts/pptx-check/compare-pdfs.py $OUT/pdf $OUT/pdf $OUT/cmp   # needs Pillow and pdftoppm

# LibreOffice
soffice --headless --convert-to pdf --outdir $OUT/lo $OUT/*.pptx
```

- `roundtrip.ts` writes each export and an `orig-` copy of its input, plus `new.pptx` (a new deck).
- `powerpoint-open.sh` reports `FAIL` when PowerPoint does not open the file within the timeout. That usually means a repair prompt.
  - It quits PowerPoint after a failure. A cold start can also time out, so run a `FAIL` again before believing it.
  - PowerPoint is sandboxed, so files are copied into its container folder first.
- `compare-pdfs.py` scores each slide 0–255, comparing the original's PDF with the export's. It writes side-by-side PNGs.
  - Scores of 0–1 mean the slides are the same.
  - PowerPoint's own autofit on open can move a title by a few points.

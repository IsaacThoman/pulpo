"""Reads every .pptx in a directory with python-pptx (slides, shapes, layouts, notes) and fails on any error.

usage: python -I python-pptx-read.py <dir>     (needs `pip install python-pptx`)
"""
import sys
from pathlib import Path

import pptx

failed = 0
for path in sorted(Path(sys.argv[1]).glob('*.pptx')):
    if path.name.startswith('orig-'):
        continue
    try:
        deck = pptx.Presentation(str(path))
        shapes = sum(len(slide.shapes) for slide in deck.slides)
        notes = sum(1 for slide in deck.slides if slide.has_notes_slide and slide.notes_slide.notes_text_frame is not None)
        layouts = sum(len(master.slide_layouts) for master in deck.slide_masters)
        for slide in deck.slides:
            for shape in slide.shapes:
                if shape.has_text_frame:
                    shape.text_frame.text
        print(f'OK   {path.name} slides={len(deck.slides)} shapes={shapes} layouts={layouts} notes={notes}')
    except Exception as error:  # noqa: BLE001 - report every failure
        failed += 1
        print(f'FAIL {path.name} {error!r}')
sys.exit(1 if failed else 0)

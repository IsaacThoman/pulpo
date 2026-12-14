"""Reads workbooks with openpyxl and prints what it saw as JSON, for the codec's interop tests.

Usage: python -I read_openpyxl.py <file.xlsx>...

For each file: its sheets with their state, dimensions, frozen pane, merges, tab colour, the
formulas and values of every non-empty cell (values from a second, data-only load, so cached
values show), conditional formatting and validation counts, images, charts, comments and
hyperlinks. Any exception is reported per file instead of stopping the run.
"""
import datetime
import json
import sys
import warnings

import openpyxl

warnings.simplefilter("ignore")


def plain(value):
    if isinstance(value, (datetime.datetime, datetime.date, datetime.time)):
        return {"date": value.isoformat()}
    if isinstance(value, (int, float, str, bool)) or value is None:
        return value
    return str(value)


def read(path):
    wb = openpyxl.load_workbook(path, rich_text=True)
    values = openpyxl.load_workbook(path, data_only=True)
    sheets = []
    for ws in wb.worksheets:
        vs = values[ws.title]
        cells = {}
        for row in ws.iter_rows():
            for cell in row:
                if cell.value is None:
                    continue
                cached = vs[cell.coordinate].value
                entry = {"value": plain(cell.value) if not isinstance(cell.value, str) or not cell.value.startswith("=") else None}
                if isinstance(cell.value, str) and cell.value.startswith("="):
                    entry["formula"] = cell.value
                elif hasattr(cell.value, "text"):
                    entry["formula"] = "=" + str(cell.value.text)
                entry["cached"] = plain(cached)
                entry["numberFormat"] = cell.number_format
                cells[cell.coordinate] = entry
        sheets.append({
            "name": ws.title,
            "state": ws.sheet_state,
            "dimensions": ws.dimensions,
            "freeze": ws.freeze_panes,
            "merges": sorted(str(r) for r in ws.merged_cells.ranges),
            "tabColor": ws.sheet_properties.tabColor.rgb if ws.sheet_properties.tabColor is not None else None,
            "cells": cells,
            "conditionalFormats": sum(len(cf.rules) for cf in ws.conditional_formatting),
            "validations": len(ws.data_validations.dataValidation),
            "images": len(ws._images),
            "charts": len(ws._charts),
            "comments": sum(1 for row in ws.iter_rows() for c in row if c.comment is not None),
            "hyperlinks": sorted(c.coordinate for row in ws.iter_rows() for c in row if c.hyperlink is not None),
            "autoFilter": ws.auto_filter.ref,
            "protected": bool(ws.protection.sheet),
        })
    return {"sheets": sheets, "definedNames": sorted(wb.defined_names.keys())}


out = {}
for path in sys.argv[1:]:
    try:
        out[path] = read(path)
    except Exception as error:  # noqa: BLE001 - reported to the caller
        out[path] = {"error": f"{type(error).__name__}: {error}"}
print(json.dumps(out))

"""Builds the xlsx codec's test workbooks with openpyxl (3.1.x).

Usage: python -I make_fixtures.py <out-dir>

Writes styles.xlsx, formulas.xlsx and features.xlsx. The LibreOffice and Excel re-saved copies
(formulas-lo.xlsx, features-excel.xlsx) are made from these by the steps in README.md.
Everything is synthetic: no third-party content.
"""
import datetime
import io
import os
import random
import struct
import sys
import zlib

from openpyxl import Workbook
from openpyxl.cell.rich_text import CellRichText, TextBlock
from openpyxl.cell.text import InlineFont
from openpyxl.chart import AreaChart, BarChart, DoughnutChart, LineChart, PieChart, Reference, ScatterChart, Series
from openpyxl.comments import Comment
from openpyxl.drawing.image import Image as XLImage
from openpyxl.formatting.rule import (CellIsRule, ColorScaleRule, DataBarRule, FormulaRule, IconSetRule, Rule)
from openpyxl.styles import Alignment, Border, Color, Font, GradientFill, PatternFill, Protection, Side
from openpyxl.styles.differential import DifferentialStyle
from openpyxl.workbook.defined_name import DefinedName
from openpyxl.worksheet.datavalidation import DataValidation
from openpyxl.worksheet.formula import ArrayFormula
from openpyxl.worksheet.hyperlink import Hyperlink

out = sys.argv[1]
os.makedirs(out, exist_ok=True)
random.seed(7)


def save(wb, name):
    wb.properties.creator = "pulpo-fixtures"
    wb.properties.created = datetime.datetime(2026, 1, 1)
    wb.properties.modified = datetime.datetime(2026, 1, 1)
    wb.save(os.path.join(out, name))


def png(width, height, rgb):
    """A small solid PNG, written without PIL so the bytes are stable."""
    raw = b"".join(b"\x00" + bytes(rgb) * width for _ in range(height))
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b""))


# ---------- styles.xlsx ----------
wb = Workbook()
ws = wb.active
ws.title = "Styled"
ws["A1"] = "Quarterly report"
ws["A1"].font = Font(bold=True, size=18, color="1F4E79", name="Georgia")
ws.merge_cells("A1:E1")
ws["A1"].alignment = Alignment(horizontal="center", vertical="center")
ws.row_dimensions[1].height = 36
thin = Side(style="thin", color="999999")
thick = Side(style="thick", color="000000")
dashed = Side(style="mediumDashed", color=Color(theme=4))
for i, h in enumerate(["Region", "Q1", "Q2", "Growth", "Due"], start=1):
    c = ws.cell(row=2, column=i, value=h)
    c.font = Font(bold=True, color="FFFFFF")
    c.fill = PatternFill("solid", fgColor="4472C4")
    c.border = Border(top=thin, bottom=thick, left=thin, right=thin)
    c.alignment = Alignment(horizontal="center")
vals = [("North", 1200.5, 1500.25), ("South", 900, 850.75), ("East", 4300.1, 5100), ("West", 75, 60)]
for r, (reg, q1, q2) in enumerate(vals, start=3):
    ws.cell(row=r, column=1, value=reg).font = Font(italic=True)
    ws.cell(row=r, column=2, value=q1).number_format = '"$"#,##0.00'
    ws.cell(row=r, column=3, value=q2).number_format = '"$"#,##0.00'
    g = ws.cell(row=r, column=4, value=f"=C{r}/B{r}-1")
    g.number_format = "0.0%"
    d = ws.cell(row=r, column=5, value=datetime.date(2026, 3 * (r - 2), 15))
    d.number_format = "yyyy-mm-dd"
ws["A8"] = "Long wrapped text in a cell that should wrap onto multiple lines"
ws["A8"].alignment = Alignment(wrap_text=True, vertical="top")
ws.merge_cells("A8:C9")
ws["E8"] = 0.123456
ws["E8"].number_format = "0.00E+00"
ws["E9"] = 1234567.891
ws["E9"].number_format = "#,##0"
ws["E10"] = 44927
ws["E10"].number_format = "mm-dd-yy"
ws["E11"] = 0.5
ws["E11"].number_format = "h:mm AM/PM"
ws["D8"] = "Strike"
ws["D8"].font = Font(strike=True, underline="single", color="C00000")
ws["D9"] = "Rotated"
ws["D9"].alignment = Alignment(text_rotation=45)
ws["D10"] = "Down"
ws["D10"].alignment = Alignment(text_rotation=135)
ws["D11"] = "Stacked"
ws["D11"].alignment = Alignment(text_rotation=255)
ws["A12"] = "Theme fill"
ws["A12"].fill = PatternFill("solid", fgColor=Color(theme=5, tint=0.5999938962981048))
ws["A12"].font = Font(color=Color(theme=1), name="Calibri", size=11)
ws["B12"] = "Pattern"
ws["B12"].fill = PatternFill("darkTrellis", fgColor="FF0000", bgColor="FFFF00")
ws["C12"] = "Gradient"
ws["C12"].fill = GradientFill(stop=("FFFFFF", "4472C4"), degree=90)
ws["D12"] = "Dashed"
ws["D12"].border = Border(left=dashed, right=dashed, top=dashed, bottom=dashed, diagonal=thin, diagonalUp=True)
ws["E12"] = "Indent"
ws["E12"].alignment = Alignment(horizontal="left", indent=2, shrink_to_fit=True)
ws["A13"] = "Unlocked"
ws["A13"].protection = Protection(locked=False, hidden=True)
ws["B13"] = "Sub"
ws["B13"].font = Font(vertAlign="subscript", u="double")
ws["C13"] = "Super"
ws["C13"].font = Font(vertAlign="superscript", size=8, color="00B050")
ws.column_dimensions["A"].width = 18
ws.column_dimensions["E"].width = 14
ws.column_dimensions["G"].hidden = True
ws.row_dimensions[14].hidden = True
ws.row_dimensions[15].height = 8
ws.freeze_panes = "B3"
ws.sheet_view.zoomScale = 120
s2 = wb.create_sheet("Second")
s2["A1"] = "Ref to Styled!B3"
s2["B1"] = "=Styled!B3*2"
s2.sheet_properties.tabColor = "FF0000"
s2.sheet_view.showGridLines = False
s2.freeze_panes = "C1"
hidden = wb.create_sheet("Hidden")
hidden["A1"] = "secret"
hidden.sheet_state = "hidden"
save(wb, "styles.xlsx")

# ---------- formulas.xlsx ----------
wb = Workbook()
data = wb.active
data.title = "Data"
data.append(["ID", "Name", "Region", "Amount", "Date", "Qty"])
regions = ["North", "South", "East", "West"]
for i in range(1, 21):
    data.append([i, f"Item {i}", regions[i % 4], round(random.uniform(10, 500), 2),
                 datetime.date(2026, 1 + (i % 12), 1 + i), i * 3])
calc = wb.create_sheet("Calc")
rows = [
    ("SUM", "=SUM(Data!D2:D21)"),
    ("AVERAGE", "=AVERAGE(Data!D2:D21)"),
    ("VLOOKUP", "=VLOOKUP(5,Data!A2:D21,2,FALSE)"),
    ("XLOOKUP", "=_xlfn.XLOOKUP(7,Data!A2:A21,Data!B2:B21)"),
    ("IF", '=IF(B2>1000,"big","small")'),
    ("INDEX/MATCH", "=INDEX(Data!B2:B21,MATCH(12,Data!A2:A21,0))"),
    ("TEXT", '=TEXT(Data!E2,"yyyy-mm-dd")'),
    ("DATE", "=DATE(2026,12,14)"),
    ("YEAR", "=YEAR(Data!E3)"),
    ("EDATE", "=EDATE(B9,1)"),
    ("EOMONTH", "=EOMONTH(B9,0)"),
    ("NETWORKDAYS", "=NETWORKDAYS(B9,DATE(2026,12,31))"),
    ("SUMIFS", '=SUMIFS(Data!D2:D21,Data!C2:C21,"North")'),
    ("COUNTIF", '=COUNTIF(Data!C2:C21,"East")'),
    ("IFERROR", '=IFERROR(1/0,"div0")'),
    ("CONCAT", '=_xlfn.CONCAT("a","b","c")'),
    ("TEXTJOIN", '=_xlfn.TEXTJOIN("-",TRUE,"x","y","z")'),
    ("SUMPRODUCT", "=SUMPRODUCT(Data!D2:D21,Data!F2:F21)"),
    ("ROUND", "=ROUND(B3,1)"),
    ("Cross-sheet", "=Data!D2+Data!D3"),
    ("Named", "=Total*2"),
    ("ROW", "=ROW()"),
    ("DATEDIF", '=DATEDIF(DATE(2026,1,1),DATE(2026,12,14),"d")'),
    ("UPPER", '=UPPER("pulpo")'),
    ("NESTED", '=IF(AND(B2>0,OR(B3>0,B4="x")),ROUND(B2/B3,2),0)'),
    ("IFS", '=_xlfn.IFS(B2>5000,"high",B2>1000,"mid",TRUE,"low")'),
    ("MAXIFS", '=_xlfn.MAXIFS(Data!D2:D21,Data!C2:C21,"West")'),
    ("Absolute", "=$B$2+B$3+$B4"),
    ("Error", "=NA()"),
    ("Bool", "=B2>B3"),
]
calc.append(["Function", "Result"])
for name, f in rows:
    calc.append([name, f])
calc["D1"] = "CSE array"
calc["D2"] = ArrayFormula("D2", "=SUM(Data!D2:D21*Data!F2:F21)")
calc["D4"] = ArrayFormula("D4:D6", "=Data!F2:F4*2")
calc.column_dimensions["A"].width = 16
calc.column_dimensions["B"].width = 22
wb.defined_names["Total"] = DefinedName("Total", attr_text="Calc!$B$2")
wb.defined_names["Regions"] = DefinedName("Regions", attr_text="Data!$C$2:$C$21")
calc.defined_names["LocalRate"] = DefinedName("LocalRate", attr_text="0.07")
save(wb, "formulas.xlsx")

# ---------- features.xlsx ----------
wb = Workbook()
ws = wb.active
ws.title = "Sales"
ws.append(["Month", "North", "South", "East", "West"])
for m in range(1, 13):
    ws.append([datetime.date(2026, m, 1), *[random.randint(50, 500) for _ in range(4)]])
for r in range(2, 14):
    ws.cell(row=r, column=1).number_format = "mmm yyyy"
ws["G1"] = "Total"
for r in range(2, 14):
    ws.cell(row=r, column=7, value=f"=SUM(B{r}:E{r})")
# conditional formatting of each common kind
red = DifferentialStyle(font=Font(color="9C0006", bold=True), fill=PatternFill(bgColor="FFC7CE"))
ws.conditional_formatting.add("B2:B13", CellIsRule(operator="greaterThan", formula=["300"], fill=PatternFill("solid", bgColor="C6EFCE"), font=Font(color="006100")))
ws.conditional_formatting.add("C2:C13", CellIsRule(operator="between", formula=["100", "200"], fill=PatternFill("solid", bgColor="FFEB9C")))
ws.conditional_formatting.add("D2:D13", ColorScaleRule(start_type="min", start_color="F8696B", mid_type="percentile", mid_value=50, mid_color="FFEB84", end_type="max", end_color="63BE7B"))
ws.conditional_formatting.add("E2:E13", DataBarRule(start_type="min", end_type="max", color="638EC6", showValue=True))
ws.conditional_formatting.add("G2:G13", IconSetRule("3TrafficLights1", "percent", [0, 33, 67]))
ws.conditional_formatting.add("A2:A13", FormulaRule(formula=["MONTH($A2)=12"], fill=PatternFill(bgColor="DDEBF7")))
top = Rule(type="top10", rank=3, dxf=red)
ws.conditional_formatting.add("B2:E13", top)
dup = Rule(type="duplicateValues", dxf=DifferentialStyle(fill=PatternFill(bgColor="E2EFDA")))
ws.conditional_formatting.add("I2:I10", dup)
text = Rule(type="containsText", operator="containsText", text="ok", dxf=DifferentialStyle(font=Font(italic=True)))
text.formula = ['NOT(ISERROR(SEARCH("ok",J2)))']
ws.conditional_formatting.add("J2:J10", text)
avg = Rule(type="aboveAverage", aboveAverage=False, dxf=red)
ws.conditional_formatting.add("C2:C13", avg)
for r, v in enumerate(["a", "b", "a", "c", "b"], start=2):
    ws.cell(row=r, column=9, value=v)
for r, v in enumerate(["ok", "not ok", "fine", "OK!"], start=2):
    ws.cell(row=r, column=10, value=v)
# data validation of each kind
dv = DataValidation(type="list", formula1='"North,South,East,West"', allow_blank=True, showDropDown=False)
dv.promptTitle = "Region"
dv.prompt = "Pick a region"
dv.showInputMessage = True
ws.add_data_validation(dv)
dv.add("L2:L10")
dv2 = DataValidation(type="whole", operator="between", formula1="0", formula2="100", errorStyle="warning", error="0 to 100", errorTitle="Score", showErrorMessage=True)
ws.add_data_validation(dv2)
dv2.add("M2:M10")
dv3 = DataValidation(type="decimal", operator="greaterThan", formula1="1.5")
ws.add_data_validation(dv3)
dv3.add("N2:N10")
dv4 = DataValidation(type="date", operator="greaterThanOrEqual", formula1="DATE(2026,1,1)")
ws.add_data_validation(dv4)
dv4.add("O2:O10")
dv5 = DataValidation(type="list", formula1="$A$2:$A$13")
ws.add_data_validation(dv5)
dv5.add("P2:P4")
dv6 = DataValidation(type="custom", formula1="ISNUMBER(Q2)")
ws.add_data_validation(dv6)
dv6.add("Q2:Q10")
dv7 = DataValidation(type="textLength", operator="lessThanOrEqual", formula1="10")
ws.add_data_validation(dv7)
dv7.add("R2:R10")
ws.auto_filter.ref = "A1:E13"
ws.auto_filter.add_filter_column(1, ["North"])
ws["A1"].comment = Comment("Months of 2026", "Ana")
ws["G1"].comment = Comment("Sum of the four regions.\nRecalculated on open.", "Bo")
ws["L1"] = "Website"
ws["L1"].hyperlink = "https://example.com/report?q=1&x=a b"
ws["M1"] = "Jump"
ws["M1"].hyperlink = Hyperlink(ref="M1", location="Charts!A1", tooltip="Go to the charts")
ws["N1"] = CellRichText(["Rich ", TextBlock(InlineFont(b=True, color="FF0000"), "bold red"), " and ", TextBlock(InlineFont(i=True, sz=14, rFont="Courier New"), "italic")])
ws.freeze_panes = "A2"
ws.sheet_properties.tabColor = "00B050"

charts = wb.create_sheet("Charts")
data_ref = Reference(ws, min_col=2, min_row=1, max_col=5, max_row=13)
cats = Reference(ws, min_col=1, min_row=2, max_row=13)
bar = BarChart()
bar.type = "col"
bar.grouping = "clustered"
bar.title = "By month"
bar.y_axis.title = "Units"
bar.add_data(data_ref, titles_from_data=True)
bar.set_categories(cats)
charts.add_chart(bar, "A1")
hbar = BarChart()
hbar.type = "bar"
hbar.grouping = "stacked"
hbar.overlap = 100
hbar.title = "Stacked"
hbar.add_data(data_ref, titles_from_data=True)
hbar.set_categories(cats)
charts.add_chart(hbar, "J1")
line = LineChart()
line.title = "Trend"
line.add_data(data_ref, titles_from_data=True)
line.set_categories(cats)
line.series[0].smooth = True
charts.add_chart(line, "A16")
area = AreaChart()
area.title = "Area"
area.grouping = "percentStacked"
area.add_data(data_ref, titles_from_data=True)
area.set_categories(cats)
charts.add_chart(area, "J16")
pie = PieChart()
pie.title = "North share"
pie.add_data(Reference(ws, min_col=2, min_row=1, max_row=5), titles_from_data=True)
pie.set_categories(Reference(ws, min_col=1, min_row=2, max_row=5))
charts.add_chart(pie, "A31")
dough = DoughnutChart()
dough.title = "South share"
dough.holeSize = 60
dough.add_data(Reference(ws, min_col=3, min_row=1, max_row=5), titles_from_data=True)
dough.set_categories(Reference(ws, min_col=1, min_row=2, max_row=5))
charts.add_chart(dough, "J31")
scatter = ScatterChart()
scatter.title = "North vs South"
scatter.style = 13
scatter.x_axis.title = "North"
scatter.y_axis.title = "South"
series = Series(Reference(ws, min_col=3, min_row=2, max_row=13), Reference(ws, min_col=2, min_row=2, max_row=13), title="Points")
series.marker.symbol = "circle"
series.graphicalProperties.line.noFill = True
scatter.series.append(series)
charts.add_chart(scatter, "A46")
charts["T1"] = "Picture"
image = XLImage(io.BytesIO(png(120, 60, (255, 140, 0))))
charts.add_image(image, "T2")
image2 = XLImage(io.BytesIO(png(40, 40, (0, 120, 215))))
image2.width, image2.height = 80, 80
charts.add_image(image2, "T8")

prot = wb.create_sheet("Protected")
prot["A1"] = "Locked"
prot["B1"] = "Editable"
prot["B1"].protection = Protection(locked=False)
prot.protection.sheet = True
prot.protection.password = "pulpo"
prot.protection.formatColumns = False
prot.protection.sort = False
wb.security.lockStructure = True
save(wb, "features.xlsx")
print("ok")

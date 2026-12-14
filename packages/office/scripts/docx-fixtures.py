"""Generate a .docx fidelity corpus with python-docx plus raw OOXML where python-docx has no API.

Writes packages/office/test-fixtures/docx/01-08 (see the README there).
Run: python docx-fixtures.py <outdir>  (needs python-docx and Pillow)
"""
import copy
import sys
from pathlib import Path

from docx import Document
from docx.enum.section import WD_ORIENT, WD_SECTION
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_BREAK, WD_COLOR_INDEX, WD_LINE_SPACING, WD_UNDERLINE
from docx.opc.constants import RELATIONSHIP_TYPE as RT
from docx.opc.packuri import PackURI
from docx.opc.part import Part
from docx.oxml import parse_xml
from docx.oxml.ns import nsdecls, qn
from docx.shared import Cm, Inches, Mm, Pt, RGBColor
from PIL import Image, ImageDraw

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else '.')
OUT.mkdir(parents=True, exist_ok=True)
W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
LOREM = ('Lorem ipsum dolor sit amet, consectetur adipiscing elit. Integer posuere erat a ante venenatis dapibus '
         'posuere velit aliquet. Cras mattis consectetur purus sit amet fermentum. Maecenas faucibus mollis interdum. ')


def letter(section):
    section.page_width, section.page_height = Inches(8.5), Inches(11)
    section.left_margin = section.right_margin = Inches(1)
    section.top_margin = section.bottom_margin = Inches(1)


def a4(section):
    section.page_width, section.page_height = Mm(210), Mm(297)
    section.left_margin = section.right_margin = Cm(2.54)
    section.top_margin = section.bottom_margin = Cm(2.54)


def add_field(paragraph, instr, placeholder='1'):
    """Complex field: begin / instrText / separate / cached result / end."""
    def run(xml):
        r = parse_xml(f'<w:r {nsdecls("w")}>{xml}</w:r>')
        paragraph._p.append(r)
    run('<w:fldChar w:fldCharType="begin"/>')
    run(f'<w:instrText xml:space="preserve"> {instr} </w:instrText>')
    run('<w:fldChar w:fldCharType="separate"/>')
    run(f'<w:t>{placeholder}</w:t>')
    run('<w:fldChar w:fldCharType="end"/>')


def set_cols(sectPr, xml):
    for old in sectPr.findall(qn('w:cols')):
        sectPr.remove(old)
    el = parse_xml(xml)
    # w:cols must precede w:docGrid etc.; inserting before docGrid keeps schema order valid for Word.
    grid = sectPr.find(qn('w:docGrid'))
    if grid is not None:
        grid.addprevious(el)
    else:
        sectPr.append(el)


def shade(cell, fill):
    tcPr = cell._tc.get_or_add_tcPr()
    tcPr.append(parse_xml(f'<w:shd {nsdecls("w")} w:val="clear" w:color="auto" w:fill="{fill}"/>'))


def make_png(path, w, h, colors, label):
    img = Image.new('RGB', (w, h), colors[0])
    d = ImageDraw.Draw(img)
    for i in range(0, w, 8):
        d.line([(i, 0), (i, h)], fill=colors[(i // 8) % len(colors)], width=4)
    d.rectangle([10, 10, w - 10, h - 10], outline='black', width=6)
    d.text((20, 20), label, fill='black')
    img.save(path)
    return path


# ---------------------------------------------------------------------------
def doc_text_formatting():
    doc = Document()
    letter(doc.sections[0])
    doc.add_heading('Text formatting and paragraph styles', 0)
    doc.add_heading('Heading 1: character formatting', 1)
    p = doc.add_paragraph('Plain, ')
    p.add_run('bold, ').bold = True
    p.add_run('italic, ').italic = True
    r = p.add_run('underline, ')
    r.underline = True
    r = p.add_run('double underline, ')
    r.underline = WD_UNDERLINE.DOUBLE
    r = p.add_run('strike, ')
    r.font.strike = True
    r = p.add_run('H')
    p.add_run('2').font.subscript = True
    p.add_run('O and E=mc')
    p.add_run('2').font.superscript = True
    p.add_run(', ')
    r = p.add_run('red text, ')
    r.font.color.rgb = RGBColor(0xC0, 0x00, 0x00)
    r = p.add_run('yellow highlight, ')
    r.font.highlight_color = WD_COLOR_INDEX.YELLOW
    r = p.add_run('shaded run, ')
    r._r.get_or_add_rPr().append(parse_xml(f'<w:shd {nsdecls("w")} w:val="clear" w:color="auto" w:fill="CCE5FF"/>'))
    r = p.add_run('small caps, ')
    r.font.small_caps = True
    r = p.add_run('ALL CAPS via property.')
    r.font.all_caps = True

    doc.add_heading('Heading 2: fonts and sizes', 2)
    for face, size in [('Arial', 9), ('Georgia', 12), ('Courier New', 11), ('Times New Roman', 16), ('Comic Sans MS', 20), ('Calibri Light', 28)]:
        p = doc.add_paragraph()
        r = p.add_run(f'{face} at {size} pt — The quick brown fox jumps over the lazy dog.')
        r.font.name = face
        r._r.get_or_add_rPr().get_or_add_rFonts().set(qn('w:eastAsia'), face)
        r.font.size = Pt(size)

    doc.add_heading('Heading 3: alignment, spacing, indentation', 3)
    for align, name in [(WD_ALIGN_PARAGRAPH.LEFT, 'Left'), (WD_ALIGN_PARAGRAPH.CENTER, 'Center'),
                        (WD_ALIGN_PARAGRAPH.RIGHT, 'Right'), (WD_ALIGN_PARAGRAPH.JUSTIFY, 'Justify')]:
        p = doc.add_paragraph(f'{name} aligned. ' + LOREM)
        p.alignment = align
    p = doc.add_paragraph('Double spaced, 12pt before / 18pt after. ' + LOREM)
    p.paragraph_format.line_spacing_rule = WD_LINE_SPACING.DOUBLE
    p.paragraph_format.space_before = Pt(12)
    p.paragraph_format.space_after = Pt(18)
    p = doc.add_paragraph('1.5 line spacing with 0.5in first-line indent. ' + LOREM * 2)
    p.paragraph_format.line_spacing = 1.5
    p.paragraph_format.first_line_indent = Inches(0.5)
    p = doc.add_paragraph('Left indent 1in, right indent 1in, hanging 0.25in. ' + LOREM * 2)
    p.paragraph_format.left_indent = Inches(1)
    p.paragraph_format.right_indent = Inches(1)
    p.paragraph_format.first_line_indent = Inches(-0.25)
    p = doc.add_paragraph('Exactly 14pt line height. ' + LOREM)
    p.paragraph_format.line_spacing = Pt(14)
    p.paragraph_format.line_spacing_rule = WD_LINE_SPACING.EXACTLY
    doc.add_paragraph('Intense quote style paragraph.', style='Intense Quote')
    doc.add_paragraph('Quote style paragraph.', style='Quote')
    p = doc.add_paragraph('Tab stops:\tafter tab\tanother')
    p.paragraph_format.tab_stops.add_tab_stop(Inches(2))
    p.paragraph_format.tab_stops.add_tab_stop(Inches(4))
    p = doc.add_paragraph('A hyperlink: ')
    rid = doc.part.relate_to('https://example.com/', RT.HYPERLINK, is_external=True)
    p._p.append(parse_xml(f'<w:hyperlink {nsdecls("w", "r")} r:id="{rid}"><w:r><w:rPr><w:rStyle w:val="Hyperlink"/><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr><w:t>example.com</w:t></w:r></w:hyperlink>'))
    p = doc.add_paragraph('Line one')
    p.add_run().add_break()
    p.add_run('line two after a soft break (Shift+Enter).')
    doc.save(OUT / '01-text-formatting.docx')


def add_multilevel_numbering(doc, kind):
    """Adds an abstractNum + num with 3 levels and returns its numId."""
    numbering = doc.part.numbering_part.element
    abs_ids = [int(a.get(qn('w:abstractNumId'))) for a in numbering.findall(qn('w:abstractNum'))]
    num_ids = [int(n.get(qn('w:numId'))) for n in numbering.findall(qn('w:num'))]
    abs_id, num_id = max(abs_ids + [0]) + 1, max(num_ids + [0]) + 1
    if kind == 'decimal':
        levels = [('decimal', '%1.'), ('lowerLetter', '%2)'), ('lowerRoman', '%3.')]
    elif kind == 'legal':
        levels = [('decimal', '%1.'), ('decimal', '%1.%2.'), ('decimal', '%1.%2.%3.')]
    else:
        levels = [('bullet', '•'), ('bullet', 'o'), ('bullet', '▪')]
    lvls = ''
    for i, (fmt, text) in enumerate(levels):
        font = '<w:rPr><w:rFonts w:ascii="Symbol" w:hAnsi="Symbol" w:hint="default"/></w:rPr>' if fmt == 'bullet' and i == 0 else (
            '<w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New" w:cs="Courier New" w:hint="default"/></w:rPr>' if fmt == 'bullet' and i == 1 else '')
        if fmt == 'bullet' and i == 0:
            text = ''
        lvls += (f'<w:lvl w:ilvl="{i}"><w:start w:val="1"/><w:numFmt w:val="{fmt}"/><w:lvlText w:val="{text}"/>'
                 f'<w:lvlJc w:val="left"/><w:pPr><w:ind w:left="{720 * (i + 1)}" w:hanging="360"/></w:pPr>{font}</w:lvl>')
    abstract = parse_xml(f'<w:abstractNum {nsdecls("w")} w:abstractNumId="{abs_id}"><w:multiLevelType w:val="multilevel"/>{lvls}</w:abstractNum>')
    first_num = numbering.find(qn('w:num'))
    if first_num is not None:
        first_num.addprevious(abstract)
    else:
        numbering.append(abstract)
    numbering.append(parse_xml(f'<w:num {nsdecls("w")} w:numId="{num_id}"><w:abstractNumId w:val="{abs_id}"/></w:num>'))
    return num_id


def list_par(doc, text, num_id, level):
    p = doc.add_paragraph(text, style='List Paragraph')
    pPr = p._p.get_or_add_pPr()
    pPr.append(parse_xml(f'<w:numPr {nsdecls("w")}><w:ilvl w:val="{level}"/><w:numId w:val="{num_id}"/></w:numPr>'))
    return p


def doc_lists():
    doc = Document()
    a4(doc.sections[0])
    doc.add_heading('Lists', 0)
    doc.add_heading('Built-in list styles', 1)
    for t in ['First bullet', 'Second bullet']:
        doc.add_paragraph(t, style='List Bullet')
    doc.add_paragraph('Nested bullet (List Bullet 2)', style='List Bullet 2')
    doc.add_paragraph('Deeper bullet (List Bullet 3)', style='List Bullet 3')
    for t in ['Step one', 'Step two', 'Step three']:
        doc.add_paragraph(t, style='List Number')
    doc.add_heading('Multi-level numbered (decimal / letter / roman)', 1)
    n = add_multilevel_numbering(doc, 'decimal')
    for text, lvl in [('Chapter', 0), ('Section a', 1), ('Section b', 1), ('Point i', 2), ('Point ii', 2), ('Section c', 1), ('Second chapter', 0)]:
        list_par(doc, text, n, lvl)
    doc.add_paragraph('Interrupting paragraph; the next list continues numbering (same numId).')
    list_par(doc, 'Third chapter (continues at 3)', n, 0)
    doc.add_heading('Legal numbering 1. / 1.1. / 1.1.1.', 1)
    n = add_multilevel_numbering(doc, 'legal')
    for text, lvl in [('Scope', 0), ('Definitions', 1), ('Terms', 2), ('Obligations', 0), ('Payment', 1)]:
        list_par(doc, text, n, lvl)
    doc.add_heading('Multi-level bullets', 1)
    n = add_multilevel_numbering(doc, 'bullet')
    for text, lvl in [('Fruit', 0), ('Apple', 1), ('Granny Smith', 2), ('Pear', 1), ('Vegetables', 0)]:
        list_par(doc, text, n, lvl)
    doc.add_heading('Checklist-ish (☐ / ☑ glyphs)', 1)
    for t in ['☐ open task', '☑ done task']:
        doc.add_paragraph(t)
    doc.save(OUT / '02-lists.docx')


def doc_tables():
    doc = Document()
    letter(doc.sections[0])
    doc.add_heading('Tables', 0)
    doc.add_paragraph('Grid table with header shading, merged cells, fixed column widths, and cell alignment.')
    t = doc.add_table(rows=5, cols=4)
    t.style = 'Table Grid'
    t.alignment = WD_TABLE_ALIGNMENT.CENTER
    widths = [Inches(1.2), Inches(2.4), Inches(1.2), Inches(1.2)]
    for row in t.rows:
        for i, w in enumerate(widths):
            row.cells[i].width = w
    hdr = ['Region', 'Description', 'Q1', 'Q2']
    for i, h in enumerate(hdr):
        c = t.rows[0].cells[i]
        c.text = ''
        r = c.paragraphs[0].add_run(h)
        r.bold = True
        r.font.color.rgb = RGBColor(0xFF, 0xFF, 0xFF)
        shade(c, '1F4E79')
    # repeat header row
    t.rows[0]._tr.get_or_add_trPr().append(parse_xml(f'<w:tblHeader {nsdecls("w")}/>'))
    data = [('North', 'Vertical merge spans two rows', '120', '140'), ('', '', '80', '95'),
            ('South', 'Horizontal merge across Q1+Q2 →', '200', ''), ('Total', 'Totals row with light shading', '400', '435')]
    for ri, row in enumerate(data, start=1):
        for ci, v in enumerate(row):
            t.rows[ri].cells[ci].text = v
            if ci >= 2:
                t.rows[ri].cells[ci].paragraphs[0].alignment = WD_ALIGN_PARAGRAPH.RIGHT
    a = t.cell(1, 0).merge(t.cell(2, 0))
    a.text = 'North'
    b = t.cell(1, 1).merge(t.cell(2, 1))
    b.text = 'Vertical merge spans two rows'
    m = t.cell(3, 2).merge(t.cell(3, 3))
    m.text = '200 (merged)'
    m.paragraphs[0].alignment = WD_ALIGN_PARAGRAPH.CENTER
    for c in t.rows[4].cells:
        shade(c, 'DDEBF7')
    shade(t.cell(3, 0), 'FFF2CC')

    doc.add_paragraph()
    doc.add_paragraph('Built-in table style "Light Grid Accent 1" with banded rows:')
    t2 = doc.add_table(rows=4, cols=3)
    t2.style = 'Light Grid Accent 1'
    for r in range(4):
        for c in range(3):
            t2.cell(r, c).text = f'R{r}C{c}'
    doc.add_paragraph()
    doc.add_paragraph('Nested table inside a cell, plus a cell with a list and multiple paragraphs:')
    t3 = doc.add_table(rows=1, cols=2)
    t3.style = 'Table Grid'
    inner = t3.cell(0, 0).add_table(rows=2, cols=2)
    inner.style = 'Table Grid'
    for r in range(2):
        for c in range(2):
            inner.cell(r, c).text = f'in {r},{c}'
    cell = t3.cell(0, 1)
    cell.text = 'First paragraph in cell'
    cell.add_paragraph('Bullet in cell', style='List Bullet')
    cell.add_paragraph('Third paragraph, ' + LOREM)
    # long table that crosses a page
    doc.add_paragraph()
    doc.add_paragraph('A 40-row table that breaks across pages (header row repeats):')
    t4 = doc.add_table(rows=41, cols=3)
    t4.style = 'Table Grid'
    for c, h in enumerate(['#', 'Item', 'Amount']):
        t4.cell(0, c).text = h
        shade(t4.cell(0, c), 'D9D9D9')
    t4.rows[0]._tr.get_or_add_trPr().append(parse_xml(f'<w:tblHeader {nsdecls("w")}/>'))
    for r in range(1, 41):
        t4.cell(r, 0).text = str(r)
        t4.cell(r, 1).text = f'Line item {r}'
        t4.cell(r, 2).text = f'{r * 13.5:.2f}'
    doc.save(OUT / '03-tables.docx')


def doc_images(tmp):
    doc = Document()
    letter(doc.sections[0])
    doc.add_heading('Images', 0)
    p1 = make_png(tmp / 'img1.png', 800, 400, ['#4F81BD', '#C0504D', '#9BBB59'], 'Inline 6in wide')
    p2 = make_png(tmp / 'img2.png', 300, 300, ['#F79646', '#8064A2'], 'Square 2in')
    doc.add_paragraph('Full-width inline picture:')
    doc.add_picture(str(p1), width=Inches(6))
    cap = doc.add_paragraph('Figure 1: A caption under the image.', style='Caption')
    doc.add_paragraph('A centered 2in picture:')
    doc.add_picture(str(p2), width=Inches(2))
    doc.paragraphs[-1].alignment = WD_ALIGN_PARAGRAPH.CENTER
    p = doc.add_paragraph('Inline image in the middle of text ')
    p.add_run().add_picture(str(p2), width=Inches(0.4))
    p.add_run(' continues after it. ' + LOREM)
    # floating image: convert an inline into an anchored, square-wrapped drawing
    p = doc.add_paragraph()
    run = p.add_run()
    run.add_picture(str(p2), width=Inches(1.5))
    inline = run._r.find('.//' + qn('wp:inline'))
    graphic = inline.find(qn('a:graphic'))
    extent = inline.find(qn('wp:extent'))
    docpr = inline.find(qn('wp:docPr'))
    anchor = parse_xml(
        f'<wp:anchor {nsdecls("wp", "a", "pic", "r")} distT="0" distB="0" distL="114300" distR="114300" simplePos="0" relativeHeight="2" '
        f'behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1"><wp:simplePos x="0" y="0"/>'
        f'<wp:positionH relativeFrom="column"><wp:align>right</wp:align></wp:positionH>'
        f'<wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV>'
        f'<wp:extent cx="{extent.get("cx")}" cy="{extent.get("cy")}"/><wp:effectExtent l="0" t="0" r="0" b="0"/>'
        f'<wp:wrapSquare wrapText="bothSides"/><wp:docPr id="{docpr.get("id")}" name="Floating"/><wp:cNvGraphicFramePr/></wp:anchor>')
    anchor.append(copy.deepcopy(graphic))
    inline.getparent().replace(inline, anchor)
    p.add_run('This paragraph has a right-floating picture with square wrapping. ' + LOREM * 4)
    doc.save(OUT / '04-images.docx')


def doc_headers_footers():
    doc = Document()
    s = doc.sections[0]
    a4(s)
    s.different_first_page_header_footer = True
    s.first_page_header.paragraphs[0].text = 'FIRST PAGE HEADER (different first page)'
    hp = s.header.paragraphs[0]
    hp.text = 'Quarterly Report — Confidential'
    hp.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    fp = s.footer.paragraphs[0]
    fp.alignment = WD_ALIGN_PARAGRAPH.CENTER
    fp.add_run('Page ')
    add_field(fp, 'PAGE', '2')
    fp.add_run(' of ')
    add_field(fp, 'NUMPAGES', '4')
    doc.add_heading('Headers, footers, page numbers, sections', 0)
    doc.add_paragraph('A4 portrait, 2.54cm margins. Page 1 uses a different first-page header. ' + LOREM * 3)
    doc.add_paragraph().add_run().add_break(WD_BREAK.PAGE)
    doc.add_heading('Second page after an explicit page break', 1)
    doc.add_paragraph(LOREM * 6)
    p = doc.add_paragraph('Paragraph with page-break-before set.')
    p.paragraph_format.page_break_before = True
    doc.add_paragraph(LOREM * 3)
    # landscape section with its own header (unlinked)
    s2 = doc.add_section(WD_SECTION.NEW_PAGE)
    s2.orientation = WD_ORIENT.LANDSCAPE
    s2.page_width, s2.page_height = Mm(297), Mm(210)
    s2.header.is_linked_to_previous = False
    s2.header.paragraphs[0].text = 'Landscape section header (unlinked)'
    doc.add_heading('Landscape section', 1)
    doc.add_paragraph('Section 2 is A4 landscape with narrow 1.27cm margins. ' + LOREM * 4)
    s2.left_margin = s2.right_margin = s2.top_margin = s2.bottom_margin = Cm(1.27)
    doc.save(OUT / '05-headers-footers-sections.docx')


def add_footnotes_part(doc):
    xml = (f'<w:footnotes {nsdecls("w")}>'
           '<w:footnote w:type="separator" w:id="-1"><w:p><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:separator/></w:r></w:p></w:footnote>'
           '<w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>'
           '</w:footnotes>')
    part = Part(PackURI('/word/footnotes.xml'), 'application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml', xml.encode(), doc.part.package)
    doc.part.relate_to(part, 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes')
    return part


def doc_review():
    doc = Document()
    letter(doc.sections[0])
    doc.add_heading('Footnotes, comments, tracked changes', 0)
    notes = []
    p = doc.add_paragraph('This sentence has a footnote')
    notes.append((1, 'The first footnote, with some explanatory text.'))
    p._p.append(parse_xml(f'<w:r {nsdecls("w")}><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteReference w:id="1"/></w:r>'))
    p.add_run(' and continues. Another claim needs a source')
    notes.append((2, 'Second footnote: Smith, J. (2020). A Book. Publisher.'))
    p._p.append(parse_xml(f'<w:r {nsdecls("w")}><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteReference w:id="2"/></w:r>'))
    p.add_run('.')
    body = ''.join(
        f'<w:footnote w:id="{i}"><w:p><w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteRef/></w:r><w:r><w:t xml:space="preserve"> {t}</w:t></w:r></w:p></w:footnote>'
        for i, t in notes)
    xml = (f'<w:footnotes {nsdecls("w")}>'
           '<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>'
           '<w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>'
           f'{body}</w:footnotes>')
    part = Part(PackURI('/word/footnotes.xml'), 'application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml', xml.encode(), doc.part.package)
    doc.part.relate_to(part, 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes')

    doc.add_heading('Comments', 1)
    p = doc.add_paragraph('The budget ')
    r = p.add_run('increased by 40% year over year')
    p.add_run(' according to finance.')
    doc.add_comment(r, text='Is this figure audited? Please cite the source.', author='Alice Reviewer', initials='AR')
    p = doc.add_paragraph('A second commented phrase: ')
    r2 = p.add_run('ship date March 3')
    doc.add_comment(r2, text='Engineering says March 10.', author='Bob', initials='B')

    doc.add_heading('Tracked changes', 1)
    p = doc.add_paragraph('The meeting is on ')
    p._p.append(parse_xml(f'<w:del {nsdecls("w")} w:id="101" w:author="Alice Reviewer" w:date="2026-11-01T10:00:00Z"><w:r><w:delText>Monday</w:delText></w:r></w:del>'))
    p._p.append(parse_xml(f'<w:ins {nsdecls("w")} w:id="102" w:author="Alice Reviewer" w:date="2026-11-01T10:00:00Z"><w:r><w:t>Tuesday</w:t></w:r></w:ins>'))
    p.add_run(' at noon in the ')
    p._p.append(parse_xml(f'<w:ins {nsdecls("w")} w:id="103" w:author="Bob" w:date="2026-11-02T09:30:00Z"><w:r><w:rPr><w:b/></w:rPr><w:t>large </w:t></w:r></w:ins>'))
    p.add_run('conference room.')
    p = doc.add_paragraph('Formatting change: ')
    r = p.add_run('this run was made bold with tracking on')
    rPr = r._r.get_or_add_rPr()
    rPr.append(parse_xml(f'<w:b {nsdecls("w")}/>'))
    rPr.append(parse_xml(f'<w:rPrChange {nsdecls("w")} w:id="104" w:author="Bob" w:date="2026-11-02T09:31:00Z"><w:rPr/></w:rPrChange>'))
    # whole inserted paragraph (paragraph mark inserted)
    p = doc.add_paragraph()
    p._p.get_or_add_pPr().append(parse_xml(f'<w:rPr {nsdecls("w")}><w:ins w:id="105" w:author="Bob" w:date="2026-11-02T09:32:00Z"/></w:rPr>'))
    p._p.append(parse_xml(f'<w:ins {nsdecls("w")} w:id="106" w:author="Bob" w:date="2026-11-02T09:32:00Z"><w:r><w:t>An entire paragraph inserted with tracking.</w:t></w:r></w:ins>'))
    doc.add_paragraph('Endnote-free trailing paragraph. ' + LOREM)
    doc.save(OUT / '06-footnotes-comments-tracked.docx')


def doc_columns_toc():
    doc = Document()
    letter(doc.sections[0])
    doc.add_heading('Columns, TOC, page breaks', 0)
    doc.add_paragraph('Table of contents (field; cached result written by generator):')
    p = doc.add_paragraph()
    add_field(p, 'TOC \\o "1-3" \\h \\z \\u', 'Right-click → Update Field to build the TOC.')
    doc.add_heading('Single-column intro', 1)
    doc.add_paragraph(LOREM * 2)
    # continuous section break -> two columns
    s = doc.add_section(WD_SECTION.CONTINUOUS)
    set_cols(s._sectPr, f'<w:cols {nsdecls("w")} w:num="2" w:space="720" w:sep="1"/>')
    doc.add_heading('Two-column section', 1)
    for i in range(4):
        doc.add_paragraph(f'Column paragraph {i + 1}. ' + LOREM * 2)
    doc.add_paragraph().add_run().add_break(WD_BREAK.COLUMN)
    doc.add_paragraph('After a column break. ' + LOREM * 2)
    s3 = doc.add_section(WD_SECTION.NEW_PAGE)
    set_cols(s3._sectPr, f'<w:cols {nsdecls("w")} w:num="1" w:space="720"/>')
    doc.add_heading('Back to one column on a new page', 1)
    doc.add_paragraph(LOREM * 3)
    doc.add_heading('Three columns, unequal', 2)
    s4 = doc.add_section(WD_SECTION.CONTINUOUS)
    set_cols(s4._sectPr, f'<w:cols {nsdecls("w")} w:num="3" w:space="360" w:equalWidth="0"><w:col w:w="2000" w:space="360"/><w:col w:w="3000" w:space="360"/><w:col w:w="2640"/></w:cols>')
    for i in range(3):
        doc.add_paragraph(f'Unequal col text {i}. ' + LOREM * 2)
    doc.save(OUT / '07-columns-toc-sections.docx')


def doc_long_report(tmp):
    """A realistic 6-8 page business report mixing everything, for pagination tests."""
    doc = Document()
    s = doc.sections[0]
    letter(s)
    s.header.paragraphs[0].text = 'ACME Corp · FY2026 Annual Report'
    fp = s.footer.paragraphs[0]
    fp.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    add_field(fp, 'PAGE', '1')
    doc.add_heading('FY2026 Annual Report', 0)
    doc.add_paragraph('Prepared by the Finance team', style='Subtitle')
    p = doc.add_paragraph()
    add_field(p, 'TOC \\o "1-2" \\h \\z \\u', 'Table of contents')
    n = add_multilevel_numbering(doc, 'legal')
    img = make_png(tmp / 'chart.png', 900, 450, ['#5B9BD5', '#ED7D31', '#A5A5A5', '#FFC000'], 'Revenue chart')
    for sec in range(1, 6):
        doc.add_heading(f'{sec}. Section {sec}', 1)
        doc.add_paragraph(LOREM * 3)
        doc.add_heading(f'{sec}.1 Highlights', 2)
        for k in range(3):
            list_par(doc, f'Highlight {k + 1}: ' + LOREM[:90], n, 1)
        if sec % 2 == 1:
            doc.add_picture(str(img), width=Inches(5.5))
            doc.add_paragraph(f'Figure {sec}: Revenue by quarter', style='Caption')
        else:
            t = doc.add_table(rows=6, cols=4)
            t.style = 'Medium Shading 1 Accent 1'
            for r in range(6):
                for c in range(4):
                    t.cell(r, c).text = ['Metric', 'Q1', 'Q2', 'Q3'][c] if r == 0 else (f'Metric {r}' if c == 0 else f'{r * c * 7}')
        doc.add_paragraph(LOREM * 4)
    doc.save(OUT / '08-long-report.docx')


if __name__ == '__main__':
    tmp = OUT / '_img'
    tmp.mkdir(exist_ok=True)
    doc_text_formatting()
    doc_lists()
    doc_tables()
    doc_images(tmp)
    doc_headers_footers()
    doc_review()
    doc_columns_toc()
    doc_long_report(tmp)
    print('ok', sorted(p.name for p in OUT.glob('*.docx')))

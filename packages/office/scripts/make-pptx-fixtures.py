"""Builds the generated .pptx fixtures in fixtures/pptx (01-layouts-4x3, 02-shapes-16x9,
03-text-stress-16x9) with python-pptx (MIT; its default template is the deck's starting point).

Run: python -I scripts/make-pptx-fixtures.py fixtures/pptx
"""
import io
import sys
from pathlib import Path

from PIL import Image, ImageDraw
from pptx import Presentation
from pptx.chart.data import CategoryChartData
from pptx.dml.color import RGBColor
from pptx.enum.chart import XL_CHART_TYPE, XL_LEGEND_POSITION
from pptx.enum.dml import MSO_THEME_COLOR
from pptx.enum.shapes import MSO_CONNECTOR, MSO_SHAPE
from pptx.enum.text import MSO_ANCHOR, MSO_AUTO_SIZE, PP_ALIGN
from pptx.oxml.ns import qn
from pptx.util import Emu, Inches, Pt
from lxml import etree

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else '.')
OUT.mkdir(parents=True, exist_ok=True)


def png(w, h, colors, label=''):
    img = Image.new('RGB', (w, h), colors[0])
    d = ImageDraw.Draw(img)
    step = max(1, w // len(colors))
    for i, c in enumerate(colors):
        d.rectangle([i * step, 0, (i + 1) * step, h], fill=c)
    d.ellipse([w * 0.3, h * 0.25, w * 0.7, h * 0.75], fill=(255, 255, 255))
    d.line([0, 0, w, h], fill=(0, 0, 0), width=6)
    buf = io.BytesIO()
    img.save(buf, 'PNG')
    buf.seek(0)
    return buf


def jpg(w, h):
    img = Image.new('RGB', (w, h))
    px = img.load()
    for x in range(w):
        for y in range(h):
            px[x, y] = (x * 255 // w, y * 255 // h, 128)
    buf = io.BytesIO()
    img.save(buf, 'JPEG', quality=85)
    buf.seek(0)
    return buf


def notes(slide, text):
    slide.notes_slide.notes_text_frame.text = text


# ---------------------------------------------------------------- 1. layouts (4:3 default template)
def layouts_43():
    prs = Presentation()  # default template is 4:3 (10in x 7.5in)
    L = prs.slide_layouts
    s = prs.slides.add_slide(L[0])
    s.shapes.title.text = 'Quarterly Review'
    s.placeholders[1].text = 'Default theme, 4:3, title slide layout'
    notes(s, 'Welcome everyone. These are speaker notes on the title slide.')

    s = prs.slides.add_slide(L[1])
    s.shapes.title.text = 'Bulleted list (inherits master bodyStyle)'
    tf = s.placeholders[1].text_frame
    tf.text = 'First level bullet'
    for lvl, t in [(1, 'Second level bullet'), (2, 'Third level'), (1, 'Back to second'), (0, 'First level again with a fairly long line of text that should wrap onto a second line in the body placeholder')]:
        p = tf.add_paragraph()
        p.text = t
        p.level = lvl
    notes(s, 'Notes: explain the bullets.\nSecond paragraph of notes.')

    s = prs.slides.add_slide(L[2])
    s.shapes.title.text = 'Section Header'
    s.placeholders[1].text = 'Section header subtitle text'

    s = prs.slides.add_slide(L[3])
    s.shapes.title.text = 'Two Content'
    s.placeholders[1].text = 'Left column'
    p = s.placeholders[1].text_frame.add_paragraph(); p.text = 'Left sub'; p.level = 1
    s.placeholders[2].text = 'Right column'

    s = prs.slides.add_slide(L[4])
    s.shapes.title.text = 'Comparison'
    for idx, t in zip([1, 2, 3, 4], ['Pros', 'Fast\nCheap', 'Cons', 'Fragile\nLoud']):
        s.placeholders[idx].text = t

    s = prs.slides.add_slide(L[5])
    s.shapes.title.text = 'Title Only + free text box'
    tb = s.shapes.add_textbox(Inches(1), Inches(2), Inches(8), Inches(1))
    tb.text_frame.text = 'Free text box with default (theme minor) font'

    s = prs.slides.add_slide(L[6])  # blank
    tb = s.shapes.add_textbox(Inches(1), Inches(3), Inches(8), Inches(1.5))
    tb.text_frame.text = 'Blank layout'
    tb.text_frame.paragraphs[0].runs[0].font.size = Pt(54)
    tb.text_frame.paragraphs[0].alignment = PP_ALIGN.CENTER

    s = prs.slides.add_slide(L[7])
    s.shapes.title.text = 'Content with Caption'
    s.placeholders[1].text = 'Main content'
    s.placeholders[2].text = 'Caption text'

    s = prs.slides.add_slide(L[8])
    s.shapes.title.text = 'Picture with Caption'
    s.placeholders[1].insert_picture(png(800, 600, [(200, 40, 40), (40, 160, 60), (40, 60, 200)]))
    s.placeholders[2].text = 'Cropped into the picture placeholder'
    prs.save(OUT / '01-layouts-4x3.pptx')


# ---------------------------------------------------------------- 2. shapes 16:9
def shapes_169():
    prs = Presentation()
    prs.slide_width = Inches(13.333)
    prs.slide_height = Inches(7.5)
    blank = prs.slide_layouts[6]
    title_only = prs.slide_layouts[5]

    s = prs.slides.add_slide(title_only)
    s.shapes.title.text = 'Autoshapes, fills, outlines'
    kinds = [MSO_SHAPE.RECTANGLE, MSO_SHAPE.ROUNDED_RECTANGLE, MSO_SHAPE.OVAL, MSO_SHAPE.ISOSCELES_TRIANGLE,
             MSO_SHAPE.RIGHT_ARROW, MSO_SHAPE.STAR_5_POINT, MSO_SHAPE.HEXAGON, MSO_SHAPE.CHEVRON,
             MSO_SHAPE.RECTANGULAR_CALLOUT, MSO_SHAPE.CLOUD, MSO_SHAPE.HEART, MSO_SHAPE.DONUT]
    for i, k in enumerate(kinds):
        x = Inches(0.5 + (i % 6) * 2.1)
        y = Inches(1.8 + (i // 6) * 2.6)
        sh = s.shapes.add_shape(k, x, y, Inches(1.8), Inches(1.8))
        sh.text_frame.text = k.name.split('.')[-1].lower()[:10]
        if i % 3 == 0:
            sh.fill.solid(); sh.fill.fore_color.rgb = RGBColor(0x2E, 0x86, 0xC1)
        elif i % 3 == 1:
            sh.fill.gradient(); sh.fill.gradient_angle = 45
            sh.fill.gradient_stops[0].color.rgb = RGBColor(0xF3, 0x9C, 0x12)
            sh.fill.gradient_stops[1].color.rgb = RGBColor(0x8E, 0x44, 0xAD)
        else:
            sh.fill.solid(); sh.fill.fore_color.theme_color = MSO_THEME_COLOR.ACCENT_6
            sh.fill.fore_color.brightness = 0.4
        sh.line.width = Pt(1 + i % 4)
        if i == 4:
            sh.rotation = 30
        if i == 7:
            sh.line.dash_style = 4  # dash
    notes(s, 'Shapes slide notes')

    s = prs.slides.add_slide(blank)
    # connectors + lines
    c = s.shapes.add_connector(MSO_CONNECTOR.STRAIGHT, Inches(1), Inches(1), Inches(6), Inches(3))
    c.line.width = Pt(3); c.line.color.rgb = RGBColor(0xC0, 0x39, 0x2B)
    ln = c.line._get_or_add_ln()
    tail = etree.SubElement(ln, qn('a:tailEnd')); tail.set('type', 'triangle')
    c2 = s.shapes.add_connector(MSO_CONNECTOR.ELBOW, Inches(7), Inches(1), Inches(12), Inches(4))
    c2.line.width = Pt(2)
    c3 = s.shapes.add_connector(MSO_CONNECTOR.STRAIGHT, Inches(1), Inches(6), Inches(6), Inches(4))  # flipped
    # connected boxes
    a = s.shapes.add_shape(MSO_SHAPE.ROUNDED_RECTANGLE, Inches(1), Inches(4.5), Inches(2), Inches(1)); a.text_frame.text = 'A'
    b = s.shapes.add_shape(MSO_SHAPE.ROUNDED_RECTANGLE, Inches(9), Inches(5.5), Inches(2), Inches(1)); b.text_frame.text = 'B'
    c4 = s.shapes.add_connector(MSO_CONNECTOR.ELBOW, 0, 0, 0, 0)
    c4.begin_connect(a, 3); c4.end_connect(b, 1)
    # group (nested)
    g = s.shapes.add_group_shape()
    g1 = g.shapes.add_shape(MSO_SHAPE.OVAL, Inches(8), Inches(0.5), Inches(1), Inches(1))
    g2 = g.shapes.add_shape(MSO_SHAPE.OVAL, Inches(9.2), Inches(0.5), Inches(1), Inches(1))
    inner = g.shapes.add_group_shape()
    inner.shapes.add_shape(MSO_SHAPE.RECTANGLE, Inches(10.4), Inches(0.5), Inches(1), Inches(1)).text_frame.text = 'in'
    inner.shapes.add_shape(MSO_SHAPE.RECTANGLE, Inches(11.6), Inches(0.5), Inches(1), Inches(1))
    g1.fill.solid(); g1.fill.fore_color.rgb = RGBColor(0x27, 0xAE, 0x60)
    # scale the group: change ext but keep chExt (tests child coordinate transform)
    xfrm = g._element.grpSpPr.find(qn('a:xfrm'))
    ext = xfrm.find(qn('a:ext'))
    ext.set('cx', str(int(int(ext.get('cx')) * 0.8)))
    ext.set('cy', str(int(int(ext.get('cy')) * 1.5)))
    tb = s.shapes.add_textbox(Inches(0.5), Inches(6.7), Inches(12), Inches(0.6))
    tb.text_frame.text = 'Lines, connectors (straight/elbow/connected), nested group scaled 0.8x by 1.5x'

    s = prs.slides.add_slide(title_only)
    s.shapes.title.text = 'Images: png, jpeg, cropped, rotated'
    s.shapes.add_picture(png(600, 400, [(230, 126, 34), (52, 152, 219)]), Inches(0.5), Inches(1.8), Inches(4))
    pic = s.shapes.add_picture(jpg(400, 300), Inches(5), Inches(1.8), Inches(4))
    pic.crop_left = 0.2; pic.crop_right = 0.1; pic.crop_top = 0.15
    pic2 = s.shapes.add_picture(png(300, 300, [(155, 89, 182)]), Inches(9.8), Inches(2), Inches(2.5))
    pic2.rotation = 15
    pic3 = s.shapes.add_picture(png(300, 300, [(26, 188, 156)]), Inches(9.8), Inches(4.8), Inches(2.5))
    pic3.line.width = Pt(4); pic3.line.color.rgb = RGBColor(0, 0, 0)

    s = prs.slides.add_slide(title_only)
    s.shapes.title.text = 'Table with merged cells'
    rows, cols = 5, 4
    t = s.shapes.add_table(rows, cols, Inches(0.8), Inches(1.8), Inches(11.5), Inches(4)).table
    data = [['Region', 'Q1', 'Q2', 'Q3'], ['North', '10', '12', '15'], ['South', '8', '9', '11'], ['East', '14', '13', '18'], ['Total', '32', '34', '44']]
    for r in range(rows):
        for cc in range(cols):
            t.cell(r, cc).text = data[r][cc]
    t.cell(4, 1).merge(t.cell(4, 2))
    t.cell(4, 1).text = '66 (merged)'
    t.cell(1, 0).fill.solid(); t.cell(1, 0).fill.fore_color.rgb = RGBColor(0xFF, 0xE0, 0x82)
    t.columns[0].width = Inches(3.5)
    t.cell(2, 3).text_frame.paragraphs[0].alignment = PP_ALIGN.RIGHT
    t.cell(2, 3).text_frame.paragraphs[0].runs[0].font.bold = True

    s = prs.slides.add_slide(title_only)
    s.shapes.title.text = 'Charts'
    cd = CategoryChartData(); cd.categories = ['Q1', 'Q2', 'Q3', 'Q4']
    cd.add_series('2025', (19.2, 21.4, 16.7, 25.1)); cd.add_series('2026', (22.3, 28.6, 15.2, 30.0))
    ch = s.shapes.add_chart(XL_CHART_TYPE.COLUMN_CLUSTERED, Inches(0.5), Inches(1.6), Inches(6), Inches(4.5), cd).chart
    ch.has_legend = True; ch.legend.position = XL_LEGEND_POSITION.BOTTOM; ch.legend.include_in_layout = False
    cd2 = CategoryChartData(); cd2.categories = ['Search', 'Chat', 'Docs']; cd2.add_series('Share', (0.5, 0.3, 0.2))
    ch2 = s.shapes.add_chart(XL_CHART_TYPE.PIE, Inches(7), Inches(1.6), Inches(5.5), Inches(4.5), cd2).chart
    ch2.has_legend = True
    ch2.plots[0].has_data_labels = True
    notes(s, 'Chart notes: column chart and pie chart.')

    s = prs.slides.add_slide(title_only)
    s.shapes.title.text = 'Line chart + hyperlink'
    cd3 = CategoryChartData(); cd3.categories = ['Jan', 'Feb', 'Mar', 'Apr', 'May']
    cd3.add_series('Users', (1, 3, 2, 5, 8)); cd3.add_series('Revenue', (2, 2, 4, 4, 6))
    s.shapes.add_chart(XL_CHART_TYPE.LINE_MARKERS, Inches(0.5), Inches(1.6), Inches(8), Inches(5), cd3)
    tb = s.shapes.add_textbox(Inches(9), Inches(2), Inches(4), Inches(1))
    r = tb.text_frame.paragraphs[0].add_run(); r.text = 'Visit pulpo'; r.hyperlink.address = 'https://example.com'
    prs.save(OUT / '02-shapes-16x9.pptx')


# ---------------------------------------------------------------- 3. text stress
def text_stress():
    prs = Presentation()
    prs.slide_width = Inches(13.333)
    prs.slide_height = Inches(7.5)
    blank = prs.slide_layouts[6]

    s = prs.slides.add_slide(blank)
    tb = s.shapes.add_textbox(Inches(0.5), Inches(0.3), Inches(6), Inches(3))
    tf = tb.text_frame; tf.word_wrap = True
    p = tf.paragraphs[0]
    for text, kw in [('Bold ', dict(bold=True)), ('italic ', dict(italic=True)), ('underline ', dict(underline=True)),
                     ('red 28pt ', dict(color=RGBColor(0xE7, 0x4C, 0x3C), size=Pt(28))), ('Georgia ', dict(name='Georgia')),
                     ('Courier New', dict(name='Courier New'))]:
        r = p.add_run(); r.text = text
        for k, v in kw.items():
            if k == 'color':
                r.font.color.rgb = v
            else:
                setattr(r.font, k, v)
    r = p.add_run(); r.text = ' strike'
    r._r.get_or_add_rPr().set('strike', 'sngStrike')
    r = p.add_run(); r.text = ' x2'
    r._r.get_or_add_rPr().set('baseline', '30000')
    r = p.add_run(); r.text = ' spaced'
    r._r.get_or_add_rPr().set('spc', '600')
    r = p.add_run(); r.text = ' CAPS'
    r._r.get_or_add_rPr().set('cap', 'all')
    p2 = tf.add_paragraph(); p2.text = 'Centered paragraph with 1.5 line spacing which wraps over multiple lines in this box.'
    p2.alignment = PP_ALIGN.CENTER; p2.line_spacing = 1.5
    p3 = tf.add_paragraph(); p3.text = 'Right aligned, space before 12pt'; p3.alignment = PP_ALIGN.RIGHT; p3.space_before = Pt(12)
    p4 = tf.add_paragraph(); p4.text = 'Justified paragraph. ' * 4; p4.alignment = PP_ALIGN.JUSTIFY

    # explicit bullets: char, autonumber, picture-less
    tb = s.shapes.add_textbox(Inches(7), Inches(0.3), Inches(6), Inches(3.4))
    tf = tb.text_frame; tf.word_wrap = True
    items = [('Custom char bullet', 0, 'char'), ('Nested dash', 1, 'dash'), ('Numbered one', 0, 'num'),
             ('Numbered two', 0, 'num'), ('Alpha sub a', 1, 'alpha'), ('Alpha sub b', 1, 'alpha'), ('Roman', 0, 'roman')]
    for i, (text, lvl, kind) in enumerate(items):
        p = tf.paragraphs[0] if i == 0 else tf.add_paragraph()
        p.text = text; p.level = lvl
        pPr = p._p.get_or_add_pPr()
        pPr.set('marL', str(342900 * (lvl + 1))); pPr.set('indent', '-342900')
        if kind == 'char':
            f = etree.SubElement(pPr, qn('a:buFont')); f.set('typeface', 'Arial')
            etree.SubElement(pPr, qn('a:buChar')).set('char', '•')
        elif kind == 'dash':
            etree.SubElement(pPr, qn('a:buChar')).set('char', '–')
        else:
            scheme = {'num': 'arabicPeriod', 'alpha': 'alphaLcParenR', 'roman': 'romanUcPeriod'}[kind]
            etree.SubElement(pPr, qn('a:buAutoNum')).set('type', scheme)

    # autofit: normAutofit shrink with fontScale, overflow box, shape-autofit
    tb = s.shapes.add_textbox(Inches(0.5), Inches(4), Inches(4), Inches(1.5))
    tf = tb.text_frame; tf.word_wrap = True
    tf.text = 'Shrink on overflow (normAutofit fontScale=62.5%). ' * 4
    for para in tf.paragraphs:
        for run in para.runs:
            run.font.size = Pt(24)
    bodyPr = tf._txBody.find(qn('a:bodyPr'))
    for ch in list(bodyPr):
        bodyPr.remove(ch)
    na = etree.SubElement(bodyPr, qn('a:normAutofit')); na.set('fontScale', '62500'); na.set('lnSpcReduction', '20000')
    sh = s.shapes.add_shape(MSO_SHAPE.RECTANGLE, Inches(4.8), Inches(4), Inches(3.5), Inches(1.2))
    sh.text_frame.text = 'Overflowing text without autofit spills out of the bottom of the box. ' * 2
    sh.text_frame.vertical_anchor = MSO_ANCHOR.TOP
    sh2 = s.shapes.add_shape(MSO_SHAPE.ROUNDED_RECTANGLE, Inches(8.7), Inches(4), Inches(4), Inches(1))
    sh2.text_frame.text = 'Resize shape to fit text (spAutoFit)'
    sh2.text_frame.auto_size = MSO_AUTO_SIZE.SHAPE_TO_FIT_TEXT
    sh2.text_frame.vertical_anchor = MSO_ANCHOR.BOTTOM
    # vertical text + insets + anchor
    sh3 = s.shapes.add_shape(MSO_SHAPE.RECTANGLE, Inches(0.5), Inches(5.8), Inches(1.2), Inches(1.6))
    sh3.text_frame.text = 'Vertical'
    sh3.text_frame._txBody.find(qn('a:bodyPr')).set('vert', 'vert270')
    sh4 = s.shapes.add_shape(MSO_SHAPE.RECTANGLE, Inches(2), Inches(5.8), Inches(4), Inches(1.6))
    sh4.text_frame.text = 'Big insets, anchored middle, left aligned'
    sh4.text_frame.margin_left = Inches(0.6); sh4.text_frame.margin_top = Inches(0.3)
    sh4.text_frame.vertical_anchor = MSO_ANCHOR.MIDDLE
    sh4.text_frame.paragraphs[0].alignment = PP_ALIGN.LEFT
    sh5 = s.shapes.add_shape(MSO_SHAPE.RECTANGLE, Inches(6.5), Inches(5.8), Inches(6.3), Inches(1.6))
    sh5.text_frame.text = 'Two columns of text (numCol=2) ' * 6
    sh5.text_frame.word_wrap = True
    sh5.text_frame._txBody.find(qn('a:bodyPr')).set('numCol', '2')

    s = prs.slides.add_slide(blank)
    tb = s.shapes.add_textbox(Inches(0.5), Inches(0.5), Inches(12), Inches(6))
    tf = tb.text_frame; tf.word_wrap = True
    samples = ['Latin: The quick brown fox jumps over the lazy dog.',
               'Accents: Ça va? Ñandú, Ærøskøbing, Zürich, Łódź.',
               'CJK: 日本語のテキスト 中文文本 한국어 텍스트',
               'Arabic (RTL): مرحبا بالعالم',
               'Hebrew (RTL): שלום עולם',
               'Emoji: 🎉 🚀 ✅',
               'Math-ish: x² + y² = z², ∑ ∫ ≠ ≤ ≥']
    for i, t in enumerate(samples):
        p = tf.paragraphs[0] if i == 0 else tf.add_paragraph()
        p.text = t
        p.runs[0].font.size = Pt(28)
    for p in tf.paragraphs[3:5]:
        p._p.get_or_add_pPr().set('rtl', '1'); p.alignment = PP_ALIGN.RIGHT
    prs.save(OUT / '03-text-stress-16x9.pptx')


if __name__ == '__main__':
    layouts_43()
    shapes_169()
    text_stress()
    print('ok')

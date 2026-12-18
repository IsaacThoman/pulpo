/**
 * A deck shaped like one made in Pulpo's editor: the Pulpo theme, elements with the editor's
 * random numeric ids and no kept XML, a picture, a table, charts made from data, a group, a
 * connector, a freeform, links, notes, a hidden slide, and transitions without raw XML.
 *
 * Used by the writer tests and by `scripts/pptx-check` (which opens it in PowerPoint, python-pptx,
 * and LibreOffice). Not part of the package's API.
 */
import { sha256Hex } from '../hash.js'
import { createInitialDeck, PULPO_LAYOUT_IDS } from '../initial.js'
import type {
  AssetRef, ChartElement, Deck, GroupElement, Paragraph, PictureElement, RunProps, ShapeElement, Slide, SlideElement, TableCell, TableElement, TextBody,
} from '../model.js'
import { orderKeyAt } from '../ydeck.js'

/** An 8 × 6 two-colour PNG. */
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAGCAIAAABxZ0isAAAAGUlEQVR42mOUizrBAANXuKPgbCYGHIAeEgBjQQKFV3SXIQAAAABJRU5ErkJggg=='

const run = (text: string, props: RunProps = {}): Paragraph['runs'][number] => ({ kind: 'text', text, props })
const para = (runs: Paragraph['runs'], props: Paragraph['props'] = {}): Paragraph => ({ props, runs })
const body = (paragraphs: Paragraph[], bodyProps: TextBody['body'] = {}): TextBody => ({ body: bodyProps, listStyle: [], paragraphs })
const plain = (...lines: string[]): TextBody => body(lines.map((line) => para([run(line)])))
const z = orderKeyAt

function shape(id: number, name: string, index: number, extra: Partial<ShapeElement>): ShapeElement {
  return { type: 'shape', id: String(id), name, z: z(index), ...extra }
}

const accent = (name: string) => ({ kind: 'scheme', name }) as const

function cell(text: string, extra: Partial<TableCell> = {}): TableCell {
  return { text: plain(text), ...extra }
}

/** The sample deck and its asset bytes by SHA-256. */
export function sampleDeck(): { deck: Deck; assets: Map<string, Uint8Array> } {
  const deck = createInitialDeck()
  const png = Uint8Array.from(atob(PNG), (char) => char.charCodeAt(0))
  const image: AssetRef = { sha256: sha256Hex(png), mime: 'image/png', width: 8, height: 6 }

  const title = deck.slides[0]!
  title.elements = title.elements.map((element) => {
    if (element.type !== 'shape') return element
    if (element.placeholder?.type === 'ctrTitle') return { ...element, text: plain('Quarterly review') }
    return {
      ...element,
      text: body([para([
        run('Made in '), run('Pulpo', { bold: true, fill: { kind: 'solid', color: accent('accent2') } }), run(' — see '),
        run('the website', { link: { url: 'https://example.com/report?q=1&r=2' }, underline: 'sng' }), run(', '), run('italic', { italic: true, size: 2000 }),
      ])]),
    }
  })
  title.notes = body([para([run('Welcome everyone.')]), para([run('Second line of the notes.')])])
  title.transition = { type: 'fade', durationMs: 700 }

  const content: Slide = {
    id: 'slide-content0001',
    order: 'a1',
    layoutId: PULPO_LAYOUT_IDS.titleAndContent,
    elements: [
      shape(1_204_331_871, 'Title 1', 0, { placeholder: { type: 'title' }, text: plain('Shapes, text, and links') }),
      shape(904_220_015, 'Content Placeholder 2', 1, {
        placeholder: { type: 'obj', idx: 1 },
        xfrm: { x: 838_200, y: 1_825_625, w: 5_000_000, h: 4_351_338 },
        text: body([
          para([run('First point')]),
          para([run('A detail, one level in')], { level: 1 }),
          para([run('Numbered')], { bullet: { type: 'autonum', scheme: 'arabicPeriod' } }),
          para([run('Right aligned, 1.5 lines')], { align: 'r', lineSpacing: { pct: 150 }, spaceBefore: { pts: 6 } }),
        ]),
      }),
      shape(51_003, 'Rectangle 3', 2, {
        xfrm: { x: 6_400_000, y: 1_900_000, w: 2_000_000, h: 1_100_000 },
        geometry: { kind: 'preset', name: 'roundRect', adj: { adj: 30_000 } },
        fill: { kind: 'solid', color: accent('accent1') },
        line: { width: 25_400, fill: { kind: 'solid', color: { kind: 'srgb', hex: '1F2937' } }, dash: 'dash' },
        text: body([para([run('Go to slide 1', { fill: { kind: 'solid', color: accent('lt1') } })], { align: 'ctr' })], { anchor: 'ctr' }),
        link: { slide: title.id },
      }),
      shape(51_004, 'Oval 4', 3, {
        xfrm: { x: 9_200_000, y: 1_900_000, w: 1_800_000, h: 1_100_000, rot: 15 },
        geometry: { kind: 'preset', name: 'ellipse' },
        fill: { kind: 'gradient', angle: 90, stops: [{ pos: 0, color: accent('accent2') }, { pos: 100, color: { kind: 'srgb', hex: 'FFD166', mods: [{ kind: 'alpha', val: 60_000 }] } }] },
        line: { fill: { kind: 'none' } },
      }),
      shape(51_005, 'Straight Arrow Connector 5', 4, {
        xfrm: { x: 8_400_000, y: 2_450_000, w: 800_000, h: 0 },
        geometry: { kind: 'preset', name: 'straightConnector1' },
        line: { width: 19_050, fill: { kind: 'solid', color: accent('tx1') }, tail: { type: 'triangle' } },
        connector: { start: { id: '51003', idx: 3 }, end: { id: '51004', idx: 2 } },
      }),
      shape(51_006, 'TextBox 6', 5, {
        textBox: true,
        xfrm: { x: 6_400_000, y: 3_300_000, w: 4_600_000, h: 400_000 },
        geometry: { kind: 'preset', name: 'rect' },
        fill: { kind: 'none' },
        text: body([para([run('A text box that grows', { size: 1600, latin: 'Georgia' })])], { wrap: 'square', autofit: { kind: 'shape' } }),
      }),
      shape(51_007, 'Freeform 7', 6, {
        xfrm: { x: 6_400_000, y: 4_000_000, w: 1_500_000, h: 1_200_000, flipH: true },
        geometry: { kind: 'custom', paths: [{ d: 'M 0 1200000 L 750000 0 L 1500000 1200000 Q 750000 800000 0 1200000 Z', w: 1_500_000, h: 1_200_000 }] },
        fill: { kind: 'pattern', preset: 'dkDnDiag', fg: accent('accent3'), bg: accent('bg1') },
        line: { width: 12_700, fill: { kind: 'solid', color: accent('accent3') } },
      }),
      {
        type: 'group', id: '51008', name: 'Group 8', z: z(7),
        xfrm: { x: 8_300_000, y: 4_000_000, w: 2_700_000, h: 1_200_000 },
        child: { x: 0, y: 0, w: 2_700_000, h: 1_200_000 },
        children: [
          shape(51_009, 'Star 9', 0, { xfrm: { x: 0, y: 0, w: 1_200_000, h: 1_200_000 }, geometry: { kind: 'preset', name: 'star5' }, fill: { kind: 'solid', color: accent('accent4') } }),
          shape(51_010, 'Hexagon 10', 1, { xfrm: { x: 1_500_000, y: 0, w: 1_200_000, h: 1_200_000 }, geometry: { kind: 'preset', name: 'hexagon' }, fill: { kind: 'solid', color: accent('accent5') }, text: plain('Hex') }),
        ],
      } satisfies GroupElement,
    ],
    notes: body([para([run('Talk about the shapes.')])]),
    transition: { type: 'push', options: { dir: 'u' }, durationMs: 500, advanceOnClick: true },
  }

  const picture: PictureElement = {
    type: 'picture', id: '73001', name: 'Picture 1', z: z(1), descr: 'Two coloured halves',
    xfrm: { x: 838_200, y: 1_700_000, w: 3_200_000, h: 2_400_000 },
    fill: { kind: 'image', image, crop: { l: 5, t: 0, r: 5, b: 0 }, stretch: { l: 0, t: 0, r: 0, b: 0 } },
    geometry: { kind: 'preset', name: 'rect' },
    line: { width: 9_525, fill: { kind: 'solid', color: accent('tx1') } },
  }
  const table: TableElement = {
    type: 'table', id: '73002', name: 'Table', z: z(2),
    xfrm: { x: 838_200, y: 4_400_000, w: 4_800_000, h: 1_112_520 },
    columns: [{ id: 'c0', w: 1_600_000 }, { id: 'c1', w: 1_600_000 }, { id: 'c2', w: 1_600_000 }],
    rows: [
      { id: 'r0', h: 370_840, cells: [cell('Region'), cell('Q1'), cell('Q2')] },
      { id: 'r1', h: 370_840, cells: [cell('North'), cell('12'), cell('15', { fill: { kind: 'solid', color: accent('accent6') } })] },
      { id: 'r2', h: 370_840, cells: [cell('Total (merged)', { gridSpan: 2 }), cell('', { hMerge: true }), cell('27', { anchor: 'ctr' })] },
    ],
    styleId: '{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}',
    flags: { firstRow: true, bandRow: true },
  }
  const categories = ['Q1', 'Q2', 'Q3', 'Q4']
  const bars: ChartElement = {
    type: 'chart', id: '73003', name: 'Chart 3', z: z(3),
    xfrm: { x: 6_000_000, y: 1_700_000, w: 5_300_000, h: 2_400_000 },
    chart: {
      title: 'Revenue',
      plots: [{
        type: 'bar', barDirection: 'col', grouping: 'clustered',
        series: [
          { name: 'North', categories, values: [12, 15, 9, 21] },
          { name: 'South', categories, values: [7, 11, null, 16], color: accent('accent2') },
        ],
      }],
      axes: [{ kind: 'category', position: 'b' }, { kind: 'value', position: 'l', majorGridlines: true }],
      legend: { position: 'b' },
    },
  }
  const pie: ChartElement = {
    type: 'chart', id: '73004', name: 'Chart 4', z: z(4),
    xfrm: { x: 6_000_000, y: 4_300_000, w: 2_500_000, h: 2_000_000 },
    chart: {
      plots: [{ type: 'pie', varyColors: true, series: [{ name: 'Share', categories: ['A', 'B', 'C'], values: [50, 30, 20] }] }],
      axes: [],
      legend: { position: 'r' },
      dataLabels: { percent: true },
    },
  }
  const line: ChartElement = {
    type: 'chart', id: '73005', name: 'Chart 5', z: z(5),
    xfrm: { x: 8_700_000, y: 4_300_000, w: 2_600_000, h: 2_000_000 },
    chart: {
      title: 'Trend',
      plots: [{ type: 'line', grouping: 'standard', series: [{ name: 'Visits', categories, values: [3, 5, 4, 8], marker: 'circle', smooth: true }] }],
      axes: [{ kind: 'category' }, { kind: 'value', min: 0, max: 10, majorUnit: 2 }],
    },
  }
  const data: Slide = {
    id: 'slide-data000002',
    order: 'a2',
    layoutId: PULPO_LAYOUT_IDS.titleOnly,
    elements: [shape(73_000, 'Title 1', 0, { placeholder: { type: 'title' }, text: plain('Pictures, tables, and charts') }), picture, table, bars, pie, line],
    transition: { type: 'vortex', options: { dir: 'r' }, durationMs: 1400 },
  }

  const hidden: Slide = {
    id: 'slide-hidden0003',
    order: 'a3',
    layoutId: PULPO_LAYOUT_IDS.blank,
    hidden: true,
    background: { fill: { kind: 'solid', color: { kind: 'srgb', hex: '0F172A' } } },
    elements: [
      shape(88_001, 'TextBox 1', 0, {
        textBox: true,
        xfrm: { x: 1_000_000, y: 3_000_000, w: 10_000_000, h: 800_000 },
        geometry: { kind: 'preset', name: 'rect' },
        text: body([para([run('Hidden backup slide <&> "quotes"', { size: 3200, fill: { kind: 'solid', color: { kind: 'srgb', hex: 'FFFFFF' } } })], { align: 'ctr' })]),
      }),
    ] satisfies SlideElement[],
    transition: { type: 'none', advanceAfterMs: 5000, advanceOnClick: false },
  }

  deck.slides.push(content, data, hidden)
  return { deck, assets: new Map([[image.sha256, png]]) }
}

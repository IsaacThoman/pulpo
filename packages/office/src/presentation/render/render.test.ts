import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { createInitialDeck, PULPO_LAYOUT_IDS } from '../initial.js'
import type { Deck, ShapeElement, Slide } from '../model.js'
import { parsePptx } from '../pptx/parse.js'
import { applyColorMods, colorCss, resolveColor, rgbaCss, type ColorContext } from './color.js'
import { cssFontName, fontsForDeck, fontStack, substituteFont } from './fonts.js'
import { findPlaceholder, partChain, placeholderChain } from './resolve.js'
import { renderLayout, renderSlide, renderSlideHtml } from './slide.js'
import { autoNumberText } from './text.js'
import { h, s, safeUrl, textContent, toHtml, type VElement, type VNode } from './vnode.js'

const FIXTURES = new URL('../../../fixtures/pptx/', import.meta.url)
const fixture = (name: string) => parsePptx(readFileSync(new URL(name, FIXTURES)))
const assetUrl = (asset: { sha256: string }) => `/assets/${asset.sha256}`

/** Every element node with `attr` = `value`. */
function find(node: VNode, predicate: (element: VElement) => boolean, out: VElement[] = []): VElement[] {
  if (typeof node === 'string') return out
  if (predicate(node)) out.push(node)
  for (const child of node.children ?? []) find(child, predicate, out)
  return out
}
const byElement = (root: VNode, id: string) => find(root, (node) => node.attrs?.['data-element-id'] === id)[0]!
const paragraphsIn = (root: VNode) => find(root, (node) => node.tag === 'p')

describe('colours', () => {
  const ctx: ColorContext = { theme: { colors: { dk1: '000000', lt1: 'FFFFFF', accent1: '4472C4', dk2: '44546A' } }, clrMap: { tx1: 'dk1', bg1: 'lt1' } }

  it('resolves scheme colours through the colour map', () => {
    expect(colorCss({ kind: 'scheme', name: 'tx1' }, ctx)).toBe('#000000')
    expect(colorCss({ kind: 'scheme', name: 'bg1' }, ctx)).toBe('#ffffff')
    expect(colorCss({ kind: 'scheme', name: 'tx2' }, ctx)).toBe('#44546a')
    expect(colorCss({ kind: 'scheme', name: 'accent9' }, ctx)).toBe('transparent')
  })

  it('applies Office’s colour transforms', () => {
    // "Accent 1, darker 25 %" and "lighter 40 %" as PowerPoint writes them.
    expect(colorCss({ kind: 'scheme', name: 'accent1', mods: [{ kind: 'lumMod', val: 75_000 }] }, ctx)).toBe('#2f5597')
    expect(colorCss({ kind: 'scheme', name: 'accent1', mods: [{ kind: 'lumMod', val: 60_000 }, { kind: 'lumOff', val: 40_000 }] }, ctx)).toBe('#8faadc')
    expect(colorCss({ kind: 'srgb', hex: 'FF0000', mods: [{ kind: 'alpha', val: 50_000 }] }, ctx)).toBe('rgba(255,0,0,0.5)')
    // Tint and shade work in linear RGB.
    expect(rgbaCss(applyColorMods([0, 0, 0, 1], [{ kind: 'tint', val: 50_000 }]))).toBe('#bcbcbc')
    expect(rgbaCss(applyColorMods([1, 1, 1, 1], [{ kind: 'shade', val: 50_000 }]))).toBe('#bcbcbc')
    expect(rgbaCss(applyColorMods([1, 0, 0, 1], [{ kind: 'comp', val: 0 }]))).toBe('#00ffff')
    expect(rgbaCss(applyColorMods([1, 0, 0, 1], [{ kind: 'gray', val: 0 }]))).toBe('#4d4d4d')
  })

  it('resolves phClr, system, preset, HSL, and scRGB colours', () => {
    expect(colorCss({ kind: 'scheme', name: 'phClr' }, { ...ctx, ph: { kind: 'scheme', name: 'accent1' } })).toBe('#4472c4')
    expect(colorCss({ kind: 'scheme', name: 'phClr' }, ctx)).toBe('transparent')
    expect(colorCss({ kind: 'system', name: 'windowText' }, ctx)).toBe('#000000')
    expect(colorCss({ kind: 'system', name: 'window', lastColor: 'F0F0F0' }, ctx)).toBe('#f0f0f0')
    expect(colorCss({ kind: 'preset', name: 'dkBlue' }, ctx)).toBe('#00008b')
    expect(colorCss({ kind: 'hsl', hue: 120, sat: 100, lum: 50 }, ctx)).toBe('#00ff00')
    expect(colorCss({ kind: 'scrgb', r: 100_000, g: 0, b: 21_404 }, ctx)).toBe('#ff007f')
    expect(resolveColor({ kind: 'srgb', hex: 'nothex' }, ctx)).toBeUndefined()
  })
})

describe('fonts', () => {
  it('backs Office fonts with metric-compatible open fonts', () => {
    expect(substituteFont('Calibri')?.family).toBe('Carlito')
    expect(substituteFont('calibri light')?.family).toBe('Carlito')
    expect(substituteFont('Times New Roman')?.family).toBe('Tinos')
    expect(substituteFont('Comic Sans MS')).toBeUndefined()
    expect(fontStack('Calibri')).toBe('"Calibri", "Carlito", sans-serif')
    expect(fontStack('Georgia')).toBe('"Georgia", "Gelasio", "Tinos", serif')
    expect(fontStack('Courier New')).toBe('"Courier New", "Cousine", monospace')
    expect(fontStack('Comic Sans MS', 'MS Gothic')).toBe('"Comic Sans MS", "MS Gothic", "Carlito", sans-serif')
  })

  it('cannot be used to break out of the style', () => {
    expect(cssFontName('Evil"; background:url(javascript:alert(1)); x:"')).toBe('"Evil background:urljavascript:alert1 x:"')
    expect(cssFontName('')).toBe('"sans-serif"')
  })

  it('lists the web fonts a deck needs', () => {
    const fonts = fontsForDeck(fixture('03-text-stress-16x9.pptx').deck)
    expect(fonts.faces).toEqual(expect.arrayContaining(['Calibri', 'Courier New', 'Georgia']))
    expect(fonts.webFonts.map((font) => font.family)).toEqual(expect.arrayContaining(['Carlito', 'Cousine', 'Gelasio']))
    expect(fontsForDeck(createInitialDeck()).webFonts.map((font) => font.family).sort()).toEqual(['Arimo', 'Carlito'])
  })
})

describe('safe output', () => {
  it('escapes text and attributes, and drops scripts and unsafe URLs', () => {
    const html = toHtml(h('div', { title: '"><script>', onclick: 'alert(1)', 'data-x': 'a&b' }, { color: 'red;background:url(x)' }, [
      '<b>bold</b>',
      h('img', { src: 'javascript:alert(1)' }),
      s('svg', {}, [s('image', { href: 'data:text/html;base64,PHNjcmlwdD4=' }), s('image', { href: 'blob:https://pulpo.example/1' })]),
    ]))
    expect(html).toBe('<div title="&quot;&gt;&lt;script&gt;" data-x="a&amp;b" style="color:redbackground:url(x)">&lt;b&gt;bold&lt;/b&gt;<img><svg xmlns="http://www.w3.org/2000/svg"><image/><image href="blob:https://pulpo.example/1"/></svg></div>')
    expect(safeUrl('https://example.com/a.png')).toBe('https://example.com/a.png')
    expect(safeUrl('/api/files/x')).toBe('/api/files/x')
    expect(safeUrl('//evil.example/x')).toBeUndefined()
    expect(safeUrl('data:image/png;base64,iVBORw0KGgo=')).toBe('data:image/png;base64,iVBORw0KGgo=')
    expect(safeUrl('data:image/svg+xml;base64,PHN2Zz4=')).toBeUndefined()
  })

  it('never turns a deck’s hyperlinks into live links', () => {
    const deck = createInitialDeck()
    const slide = deck.slides[0]!
    const title = slide.elements[0] as ShapeElement
    title.text = { body: {}, listStyle: [], paragraphs: [{ props: {}, runs: [{ kind: 'text', text: 'Click', props: { link: { url: 'javascript:alert(1)' } } }] }] }
    const html = renderSlideHtml(deck, slide)
    expect(html).not.toMatch(/href=|<a /)
    expect(html).toContain('data-link-url="javascript:alert(1)"')
  })
})

describe('drawing slides', () => {
  it('draws the initial deck’s Title slide at 96 dpi, with prompts only in edit mode', () => {
    const deck = createInitialDeck()
    const shown = renderSlide(deck, deck.slides[0]!)
    expect(shown.width).toBe(1280)
    expect(shown.height).toBe(720)
    expect(shown.node.style).toMatchObject({ width: '1280px', height: '720px', position: 'relative' })
    expect(textContent(shown.node)).toBe('')
    const editing = renderSlide(deck, deck.slides[0]!, { placeholderPrompt: (type) => (type === 'ctrTitle' ? 'Click to add title' : 'Click to add subtitle') })
    expect(textContent(editing.node)).toBe('Click to add titleClick to add subtitle')
    // The title takes the layout's position: 1,524,000 EMU = 160 px.
    expect(byElement(editing.node, '2').style).toMatchObject({ left: '160px', width: '960px' })
    const prompt = find(editing.node, (node) => node.attrs?.['data-prompt'] !== undefined)
    expect(prompt).toHaveLength(2)
    // Title text is 60 pt (80 px) from the layout's list style, centred, in the theme's major font.
    const [title] = paragraphsIn(byElement(editing.node, '2'))
    expect(title!.style).toMatchObject({ 'font-size': '80px', 'text-align': 'center', 'font-family': '"Arial", "Arimo", "Carlito", sans-serif' })
  })

  it('draws every layout of the initial deck', () => {
    const deck = createInitialDeck()
    for (const id of Object.values(PULPO_LAYOUT_IDS)) {
      const layout = renderLayout(deck, id)
      expect(layout.warnings).toEqual([])
      expect(toHtml(layout.node)).toContain(`data-layout="${id}"`)
    }
    expect(textContent(renderLayout(deck, PULPO_LAYOUT_IDS.comparison).node)).toContain('Click to edit Master text styles')
  })

  it('follows PowerPoint’s measured text rules', () => {
    const { deck } = fixture('03-text-stress-16x9.pptx')
    const slide = renderSlide(deck, deck.slides[0]!, { assetUrl })
    const paragraphs = paragraphsIn(slide.node)
    // Single spacing is 1.2 × the size; 150 % spacing is 1.8.
    expect(paragraphs.some((p) => p.style?.['line-height'] === '1.8')).toBe(true)
    expect(paragraphs.filter((p) => p.style?.['line-height'] === '1.2').length).toBeGreaterThan(3)
    // Space before is ignored on the first paragraph of each text body.
    const bodies = find(slide.node, (node) => node.attrs?.['data-text-for'] !== undefined)
    for (const body of bodies) expect(paragraphsIn(body)[0]!.style!['margin-top']).toBe('0px')
    // Autofit text uses the stored font scale: 62.5 % of 24 pt is 15 pt (20 px).
    const shrunk = deck.slides[0]!.elements.find((element) => element.type === 'shape' && element.text?.body.autofit?.kind === 'normal' && element.text.body.autofit.fontScale === 62_500)!
    expect(paragraphsIn(byElement(slide.node, shrunk.id))[0]!.style!['font-size']).toBe('20px')
    // Numbered paragraphs count per level and scheme.
    const bullets = find(slide.node, (node) => node.attrs?.['data-bullet'] !== undefined)
    expect(bullets.every((node) => node.style?.['white-space'] === 'nowrap')).toBe(true)
    expect(bullets.map((node) => textContent(node))).toEqual(expect.arrayContaining(['1.', '2.', 'a)', 'b)', 'I.']))
  })

  it('keeps an empty paragraph and a trailing line break one line tall', () => {
    const deck = createInitialDeck()
    const slide: Slide = structuredClone(deck.slides[0]!)
    const title = slide.elements[0] as ShapeElement
    title.text = {
      body: {}, listStyle: [], paragraphs: [
        { props: {}, runs: [{ kind: 'text', text: 'Line', props: {} }, { kind: 'break', props: {} }] },
        { props: {}, runs: [], endProps: { size: 4000 } },
      ],
    }
    const [first, second] = paragraphsIn(byElement(renderSlide(deck, slide).node, '2'))
    expect(textContent(first!)).toBe('Line​')
    expect(textContent(second!)).toBe('​')
    expect((second!.children![0] as VElement).style!['font-size']).toBe(`${Math.round((40 * 96 / 72) * 100) / 100}px`)
  })

  it('resolves placeholders from slide to layout to master', () => {
    const { deck } = fixture('01-layouts-4x3.pptx')
    const slide = deck.slides[1]!
    const chain = partChain(deck, { slide })
    const content = slide.elements[1]!
    const resolved = placeholderChain(content, 'slide', chain.layout, chain.master)
    expect(resolved.category).toBe('body')
    // Master body placeholder, then the layout's content placeholder, then the slide's own.
    expect(resolved.elements).toHaveLength(3)
    expect(resolved.elements[0]).toBe(chain.master!.elements.find((element) => element.placeholder?.type === 'body'))
    expect(resolved.elements[1]!.placeholder).toMatchObject({ idx: content.placeholder!.idx })
    expect(resolved.elements[2]).toBe(content)
    expect(findPlaceholder(chain.layout!.elements, { type: 'title' }, 'layout')?.placeholder?.type).toBe('title')
    // Inherited bullets come from the master's body style.
    const drawn = renderSlide(deck, slide)
    const bullets = find(byElement(drawn.node, content.id), (node) => node.attrs?.['data-bullet'] !== undefined)
    expect(bullets.length).toBe(5)
  })

  it('draws tables with their style, and charts from cached values', () => {
    const { deck } = fixture('02-shapes-16x9.pptx')
    const tableSlide = renderSlide(deck, deck.slides[3]!)
    const cells = find(tableSlide.node, (node) => node.tag === 'td')
    // 4 × 5 cells, one merged away.
    expect(cells).toHaveLength(19)
    // Medium Style 2 – Accent 1 (built in, not in the file): an accent 1 header row.
    expect(cells[0]!.style?.background).toBe('#4f81bd')
    expect(cells.find((cell) => cell.attrs?.colspan === '2')).toBeDefined()
    const chartSlide = renderSlide(deck, deck.slides[4]!)
    const charts = find(chartSlide.node, (node) => node.attrs?.['data-element-type'] === 'chart')
    expect(charts.length).toBeGreaterThan(0)
    expect(find(charts[0]!, (node) => node.tag === 'rect').length).toBeGreaterThan(8)
    expect(textContent(charts[0]!)).toContain('Q1')
  })

  it('lets the host draw charts and skip text it is editing', () => {
    const { deck } = fixture('02-shapes-16x9.pptx')
    const slide = deck.slides.find((item) => item.elements.some((element) => element.type === 'chart'))!
    const drawn = renderSlide(deck, slide, { renderChart: (element) => h('div', { 'data-echarts': element.id }) })
    expect(find(drawn.node, (node) => node.attrs?.['data-echarts'] !== undefined).length).toBe(slide.elements.filter((element) => element.type === 'chart').length)
    const title = slide.elements.find((element) => element.placeholder)!
    const omitted = renderSlide(deck, slide, { omitText: new Set([title.id]) })
    expect(find(omitted.node, (node) => node.attrs?.['data-text-for'] === title.id)).toEqual([])
    expect(byElement(renderSlide(deck, slide, { hide: new Set([title.id]) }).node, title.id)).toBeUndefined()
  })

  it('draws pictures clipped and cropped, through the host’s URLs only', () => {
    const { deck } = fixture('02-shapes-16x9.pptx')
    const drawn = renderSlide(deck, deck.slides[2]!, { assetUrl })
    const images = find(drawn.node, (node) => node.tag === 'image')
    expect(images.length).toBeGreaterThan(2)
    expect(images.every((image) => String(image.attrs!.href).startsWith('/assets/'))).toBe(true)
    // Without URLs, pictures draw as grey boxes.
    const offline = renderSlide(deck, deck.slides[2]!)
    expect(find(offline.node, (node) => node.tag === 'image')).toEqual([])
    expect(find(offline.node, (node) => node.attrs?.['data-missing-image'] !== undefined).length).toBeGreaterThan(2)
  })

  it('draws every fixture slide, with ids unique to each drawing', () => {
    for (const name of readdirSync(FIXTURES).filter((file) => file.endsWith('.pptx'))) {
      const { deck } = fixture(name)
      for (const slide of deck.slides) {
        const first = renderSlideHtml(deck, slide, { assetUrl })
        const second = renderSlideHtml(deck, slide, { assetUrl })
        expect(first.length).toBeGreaterThan(100)
        const ids = (html: string) => [...html.matchAll(/ id="([^"]+)"/g)].map((match) => match[1])
        expect(new Set(ids(first)).size).toBe(ids(first).length)
        if (ids(first).length) expect(ids(first)[0]).not.toBe(ids(second)[0])
      }
    }
  })

  it('draws the same thing for the same input and id prefix', () => {
    const { deck } = fixture('poi-backgrounds.pptx') as { deck: Deck }
    for (const slide of deck.slides) {
      expect(renderSlideHtml(deck, slide, { idPrefix: 't-', assetUrl })).toBe(renderSlideHtml(deck, slide, { idPrefix: 't-', assetUrl }))
    }
  })
})

describe('automatic numbering', () => {
  it.each([
    ['arabicPeriod', 3, '3.'],
    ['arabicParenR', 12, '12)'],
    ['alphaLcParenBoth', 2, '(b)'],
    ['alphaUcPeriod', 28, 'BB.'],
    ['alphaLcPeriod', -5, 'a.'],
    ['alphaLcPeriod', 10_000_000, 'jjjjjjjjjj.'],
    ['romanUcPeriod', 4, 'IV.'],
    ['romanLcParenR', 9, 'ix)'],
    ['arabicPlain', 5, '5'],
    ['circleNumDbPlain', 3, '③'],
  ])('%s %d → %s', (scheme, n, expected) => {
    expect(autoNumberText(scheme, n)).toBe(expected)
  })
})

describe('hardening: slide bounds, URL attributes, and charts', () => {
  it('clamps extreme slide dimensions in renderSlide', () => {
    const deck = createInitialDeck()
    deck.size = { cx: 10, cy: 999_999_999 }
    const rendered = renderSlide(deck, deck.slides[0]!)
    expect(rendered.width).toBe(96) // 914_400 / 9525
    expect(rendered.height).toBe(5376) // 51_206_400 / 9525
  })

  it('strips unsafe URL attributes case-insensitively and covers formaction/action/poster', () => {
    const html = toHtml(h('form', {
      ACTION: 'javascript:alert(1)',
      HREF: 'javascript:alert(2)',
      SRC: 'javascript:alert(3)',
      'XLINK:HREF': 'javascript:alert(4)',
      formaction: 'javascript:alert(5)',
      poster: 'data:text/html;base64,PHNjcmlwdD4=',
    }))
    expect(html).not.toContain('javascript:')
    expect(html).not.toContain('data:text/html')
  })

  it('handles large scatter/cartesian series and non-positive majorUnit without crashing', () => {
    const deck = createInitialDeck()
    const bigValues = Array.from({ length: 150_000 }, (_, i) => i % 100)
    deck.slides[0]!.elements.push(
      {
        type: 'chart',
        id: 'c1',
        name: 'BigScatter',
        z: 'z1',
        xfrm: { x: 0, y: 0, w: 3_000_000, h: 2_000_000 },
        chart: { plots: [{ type: 'scatter', series: [{ name: 'S', categories: [], xValues: bigValues, values: bigValues }] }], axes: [] },
      },
      {
        type: 'chart',
        id: 'c2',
        name: 'BadStep',
        z: 'z2',
        xfrm: { x: 0, y: 0, w: 3_000_000, h: 2_000_000 },
        chart: {
          plots: [{ type: 'bar', series: [{ name: 'S', categories: ['A', 'B'], values: [10, 20] }] }],
          axes: [{ kind: 'value', majorUnit: 0 }, { kind: 'category' }],
        },
      },
    )
    const rendered = renderSlide(deck, deck.slides[0]!)
    const html = toHtml(rendered.node)
    expect(html).not.toContain('NaN')
    expect(html).not.toContain('Infinity')
  })
})

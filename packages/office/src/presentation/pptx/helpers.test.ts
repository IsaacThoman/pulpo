import { describe, expect, it } from 'vitest'
import { parseChartPart } from './chart.js'
import { imageSize } from './image-size.js'
import { namespaceDeclarations, parseXmlTree, rawXml } from './xml.js'

describe('raw XML', () => {
  it('declares the namespaces a kept subtree uses, including mc:Ignorable prefixes', () => {
    const root = parseXmlTree('<p:sld xmlns:p="urn:p" xmlns:a="urn:a" xmlns:mc="urn:mc" xmlns:p14="urn:p14"><p:extLst mc:Ignorable="p14"><a:ext uri="x"><p14:thing val="1 &amp; 2"/></a:ext></p:extLst></p:sld>')
    const extLst = root.c[0]!
    expect(rawXml(extLst, namespaceDeclarations(root))).toBe(
      '<p:extLst xmlns:a="urn:a" xmlns:mc="urn:mc" xmlns:p="urn:p" xmlns:p14="urn:p14" mc:Ignorable="p14"><a:ext uri="x"><p14:thing val="1 &amp; 2"/></a:ext></p:extLst>',
    )
  })

  it('refuses DOCTYPEs and runaway nesting', () => {
    expect(() => parseXmlTree('<!DOCTYPE x [<!ENTITY e "e">]><x>&e;</x>')).toThrow()
    expect(() => parseXmlTree(`${'<a>'.repeat(400)}${'</a>'.repeat(400)}`)).toThrow()
  })
})

describe('image sizes', () => {
  it('reads PNG, GIF, BMP, and SVG headers without decoding', () => {
    const png = new Uint8Array(24)
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    new DataView(png.buffer).setUint32(16, 640)
    new DataView(png.buffer).setUint32(20, 480)
    expect(imageSize(png)).toEqual({ width: 640, height: 480 })
    const gif = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 10, 0, 20, 0, 0, 0])
    expect(imageSize(gif)).toEqual({ width: 10, height: 20 })
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 150"><rect/></svg>')
    expect(imageSize(svg, 'image/svg+xml')).toEqual({ width: 300, height: 150 })
    expect(imageSize(new Uint8Array([1, 2, 3]))).toBeUndefined()
    // A header claiming an absurd size is not trusted.
    new DataView(png.buffer).setUint32(16, 0xffffffff)
    expect(imageSize(png)).toBeUndefined()
  })
})

describe('chart parts', () => {
  it('reads cached series, axes, legend, and text size', () => {
    const chart = parseChartPart(parseXmlTree(`<c:chartSpace xmlns:c="urn:c" xmlns:a="urn:a"><c:chart><c:autoTitleDeleted val="1"/><c:plotArea>
      <c:barChart><c:barDir val="bar"/><c:grouping val="stacked"/><c:varyColors val="0"/>
        <c:ser><c:idx val="0"/><c:tx><c:strRef><c:strCache><c:pt idx="0"><c:v>Sales</c:v></c:pt></c:strCache></c:strRef></c:tx>
          <c:cat><c:strRef><c:strCache><c:ptCount val="2"/><c:pt idx="0"><c:v>A</c:v></c:pt><c:pt idx="1"><c:v>B</c:v></c:pt></c:strCache></c:strRef></c:cat>
          <c:val><c:numRef><c:numCache><c:ptCount val="2"/><c:pt idx="1"><c:v>4.5</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser>
        <c:gapWidth val="80"/><c:axId val="1"/><c:axId val="2"/></c:barChart>
      <c:catAx><c:axId val="1"/><c:axPos val="l"/></c:catAx><c:valAx><c:axId val="2"/><c:scaling><c:max val="10"/></c:scaling><c:axPos val="b"/></c:valAx>
    </c:plotArea><c:legend><c:legendPos val="r"/></c:legend></c:chart><c:txPr><a:bodyPr/><a:p><a:pPr><a:defRPr sz="1200"/></a:pPr></a:p></c:txPr></c:chartSpace>`))
    expect(chart.plots[0]).toMatchObject({ type: 'bar', barDirection: 'bar', grouping: 'stacked', gapWidth: 80 })
    expect(chart.plots[0]!.series[0]).toMatchObject({ name: 'Sales', categories: ['A', 'B'], values: [null, 4.5] })
    expect(chart.axes.find((axis) => axis.kind === 'value')).toMatchObject({ max: 10 })
    expect(chart).toMatchObject({ autoTitleDeleted: true, legend: { position: 'r' }, textSize: 1200 })
    expect(parseChartPart(null)).toEqual({ plots: [], axes: [] })
  })

  it('does not allocate for huge empty ptCount and enforces series and per-chart point budgets', () => {
    const emptyHuge = parseChartPart(parseXmlTree(`<c:chartSpace xmlns:c="urn:c"><c:chart><c:plotArea><c:barChart>
      <c:ser><c:cat><c:strRef><c:strCache><c:ptCount val="99999999"/></c:strCache></c:strRef></c:cat>
        <c:val><c:numRef><c:numCache><c:ptCount val="99999999"/></c:numCache></c:numRef></c:val></c:ser>
    </c:barChart></c:plotArea></c:chart></c:chartSpace>`))
    expect(emptyHuge.plots[0]!.series[0]!.categories).toEqual([])
    expect(emptyHuge.plots[0]!.series[0]!.values).toEqual([])

    const manySeries = Array.from({ length: 20 }, (_, i) =>
      `<c:ser><c:val><c:numRef><c:numCache><c:ptCount val="5"/>${Array.from({ length: 5 }, (__, j) => `<c:pt idx="${j}"><c:v>${i + j}</c:v></c:pt>`).join('')}</c:numCache></c:numRef></c:val></c:ser>`,
    ).join('')
    const boundedSeries = parseChartPart(
      parseXmlTree(`<c:chartSpace xmlns:c="urn:c"><c:chart><c:plotArea><c:lineChart>${manySeries}</c:lineChart></c:plotArea></c:chart></c:chartSpace>`),
      undefined,
      { maxChartSeries: 4, maxChartPointsPerChart: 12 },
    )
    expect(boundedSeries.plots[0]!.series).toHaveLength(4)
    const totalPoints = boundedSeries.plots[0]!.series.reduce((sum, s) => sum + s.values.length, 0)
    expect(totalPoints).toBe(12)
  })
})

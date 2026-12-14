// @vitest-environment jsdom
import { DOMParser as ProseMirrorDOMParser, DOMSerializer } from '@tiptap/pm/model'
import { describe, expect, it } from 'vitest'
import { documentSchema } from './schema.js'
import { ASSET, doc, node, p, richDocument, text } from './test.helpers.js'
import type { DocumentJSON } from './ydoc.js'

const schema = documentSchema()

function toHtml(json: DocumentJSON): string {
  const container = document.createElement('div')
  container.appendChild(DOMSerializer.fromSchema(schema).serializeFragment(node(json).content))
  return container.innerHTML
}

function fromHtml(html: string) {
  const container = document.createElement('div')
  container.innerHTML = html
  return ProseMirrorDOMParser.fromSchema(schema).parse(container)
}

/** The document with the marks and attributes pasting cannot carry removed. */
function withoutUnpasteable(json: DocumentJSON): DocumentJSON {
  const strip = (item: DocumentJSON): DocumentJSON | null => {
    const marks = item.marks?.filter((mark) => !['comment', 'suggestionInsert', 'suggestionDelete', 'suggestionFormat'].includes(mark.type))
    const attrs = item.attrs ? Object.fromEntries(Object.entries(item.attrs).filter(([key]) => key !== 'suggestion')) : undefined
    return {
      ...item,
      ...(attrs ? { attrs } : {}),
      ...(item.marks ? { marks } : {}),
      ...(item.content ? { content: item.content.map(strip).filter((child): child is DocumentJSON => !!child) } : {}),
    }
  }
  return strip(json)!
}

describe('Docs schema HTML', () => {
  it('copies and pastes every value inside Pulpo', () => {
    const json = richDocument()
    const parsed = fromHtml(toHtml(json))
    expect(parsed.toJSON()).toEqual(node(withoutUnpasteable(json)).toJSON())
  })

  it('renders headings as heading elements and other styles as paragraphs', () => {
    const html = toHtml(doc(p('A', { styleId: 'Heading2' }), p('B', { styleId: 'Title' }), p('C')))
    expect(html).toContain('<h2 data-style-id="Heading2">A</h2>')
    expect(html).toContain('<p data-style-id="Title">B</p>')
    expect(html).toContain('<p>C</p>')
  })

  it('reads pasted headings, quotes, and paragraph CSS', () => {
    const parsed = fromHtml([
      '<h3>Heading</h3>',
      '<blockquote><p>Quoted</p></blockquote>',
      '<p style="margin-left: 48px; text-indent: -0.25in; margin-top: 12pt; margin-bottom: 6pt; line-height: 1.38; text-align: center">Styled</p>',
    ].join(''))
    expect(parsed.child(0).attrs.styleId).toBe('Heading3')
    expect(parsed.child(1).attrs.styleId).toBe('Quote')
    expect(parsed.child(2).attrs).toMatchObject({ indentLeft: 36, indentFirstLine: -18, spaceBefore: 12, spaceAfter: 6, lineSpacing: 1.15, textAlign: 'center' })
    expect(fromHtml('<p style="line-height: 2.3">x</p>').firstChild!.attrs.lineSpacing).toBe(2)
    expect(fromHtml('<p style="line-height: 1.15">x</p>').firstChild!.attrs.lineSpacing).toBe(1)
  })

  it('reads pasted character formatting into validated values', () => {
    const parsed = fromHtml('<p><span style="font-family: &quot;Times New Roman&quot;, serif; font-size: 16px; color: rgb(255, 0, 0); background-color: transparent">x</span><mark>y</mark></p>')
    const [x, y] = [parsed.firstChild!.child(0), parsed.firstChild!.child(1)]
    expect(x.marks.map((mark) => [mark.type.name, mark.attrs])).toEqual([['textStyle', expect.objectContaining({ fontFamily: 'Times New Roman', fontSize: 12, color: '#ff0000', backgroundColor: null })]])
    expect(y.marks[0]!.attrs.color).toBe('#ffff00')
  })

  it('never takes comments, suggestions, or images without an asset from pasted HTML', () => {
    const parsed = fromHtml([
      '<p><span class="pulpo-comment" data-comment-id="c1">a</span>',
      '<span class="pulpo-suggestion-insert" data-suggestion-id="s" data-change-id="c">b</span>',
      '<img src="https://tracker.example/pixel.gif">',
      `<img data-asset="${ASSET}" src="https://tracker.example/x.gif" alt="ok"></p>`,
    ].join(''))
    const paragraph = parsed.firstChild!
    expect(paragraph.textContent).toBe('ab')
    paragraph.forEach((child) => expect(child.marks).toEqual([]))
    const images: Record<string, unknown>[] = []
    parsed.descendants((child) => {
      if (child.type.name === 'image') images.push(child.attrs)
    })
    expect(images).toEqual([expect.objectContaining({ asset: ASSET, alt: 'ok' })])
    expect(images[0]).not.toHaveProperty('src')
  })

  it('validates values before writing them into CSS', () => {
    const html = toHtml(doc(p([text('x', [{ type: 'textStyle', attrs: { color: 'red; background-image: url(https://evil.example)', fontFamily: 'Arial; background: url(x)', fontSize: '12pt; x: y' } }])], {
      shading: 'url(javascript:alert(1))', indentLeft: '10pt; position: fixed', borders: { top: { style: 'single;', width: 1 } },
    })))
    expect(html).not.toMatch(/url\(|position|javascript/)
    expect(html).toContain('font-family: &quot;Arial&quot;')
  })

  it('renders fonts with metric-compatible fallbacks', () => {
    const html = toHtml(doc(p([text('x', [{ type: 'textStyle', attrs: { fontFamily: 'Calibri' } }])])))
    expect(html).toContain('font-family: &quot;Calibri&quot;, &quot;Carlito&quot;, sans-serif')
  })

  it('reads data attributes it wrote even when they hold JSON', () => {
    const parsed = fromHtml(`<p data-tabs='[{"position":36,"align":"center"},{"position":0,"align":"left"}]' data-list-id="L1" data-list-level="2" data-checked="true">x</p>`)
    expect(parsed.firstChild!.attrs).toMatchObject({ tabs: [{ position: 0, align: 'left' }, { position: 36, align: 'center' }], listId: 'L1', listLevel: 2, checked: true })
  })
})

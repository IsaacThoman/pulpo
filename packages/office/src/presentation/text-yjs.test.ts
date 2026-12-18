import { prosemirrorJSONToYXmlFragment, yXmlFragmentToProsemirrorJSON } from '@tiptap/y-tiptap'
import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import type { Paragraph } from './model.js'
import { slideTextSchema } from './text-schema.js'
import { marksToRunProps, paragraphText, readParagraphs, runPropsToMarks, writeParagraphs } from './text-yjs.js'

const PARAGRAPHS: Paragraph[] = [
  {
    props: { align: 'ctr', lineSpacing: { pct: 90 }, spaceBefore: { pts: 6 }, bullet: { type: 'char', char: '•', font: 'Arial' } },
    runs: [
      { kind: 'text', text: 'Bold ', props: { bold: true, size: 2400 } },
      { kind: 'text', text: 'and linked', props: { italic: false, link: { url: 'https://example.com/', tooltip: 'Example' }, fill: { kind: 'solid', color: { kind: 'scheme', name: 'accent1', mods: [{ kind: 'lumMod', val: 75_000 }] } } } },
      { kind: 'break', props: { size: 2400 } },
      { kind: 'text', text: 'after a break', props: { latin: '+mj-lt', baseline: 30_000, caps: 'small', spacing: -50 } },
    ],
    endProps: { size: 2400, lang: 'en-US' },
  },
  {
    props: { level: 2, bullet: { type: 'autonum', scheme: 'romanUcPeriod', startAt: 3 }, marL: 685_800, indent: -228_600 },
    runs: [
      { kind: 'text', text: 'Slide ', props: {} },
      { kind: 'field', fieldType: 'slidenum', id: '{B6F15528-21DE-4FAA-801E-634DDDAF4B2B}', text: '4', props: { underline: 'dbl' } },
      { kind: 'text', text: ' strikes', props: { strike: 'sngStrike', highlight: { kind: 'srgb', hex: 'FFFF00' }, extra: { attrs: { kern: '1200' }, xml: '<a:effectLst xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"/>' } } },
    ],
  },
  { props: {}, runs: [], endProps: { size: 1800 } },
]

describe('slide text in Yjs', () => {
  it('round-trips paragraphs through a fragment', () => {
    const doc = new Y.Doc()
    const fragment = doc.getXmlFragment('t')
    writeParagraphs(fragment, PARAGRAPHS)
    expect(readParagraphs(fragment)).toEqual(PARAGRAPHS)
    expect(PARAGRAPHS.map(paragraphText)).toEqual(['Bold and linked\nafter a break', 'Slide 4 strikes', ''])
  })

  it('writes what TipTap’s Yjs binding reads, and reads what it writes', () => {
    const schema = slideTextSchema()
    const doc = new Y.Doc()
    const ours = doc.getXmlFragment('ours')
    writeParagraphs(ours, PARAGRAPHS)
    // TipTap reads our fragment into a valid document of the slide-text schema…
    const json = yXmlFragmentToProsemirrorJSON(ours)
    const node = schema.nodeFromJSON(json)
    node.check()
    expect(node.childCount).toBe(3)
    expect(node.child(0).attrs.align).toBe('ctr')
    expect(node.child(1).attrs.level).toBe(2)
    // Fields are atoms: their text is an attribute.
    expect(node.textContent).toBe('Bold and linkedafter a breakSlide  strikes')
    expect(node.child(1).child(1).type.name).toBe('field')
    // …and what TipTap writes for that document reads back as the same paragraphs.
    const theirs = prosemirrorJSONToYXmlFragment(schema, json, doc.getXmlFragment('theirs'))
    expect(readParagraphs(theirs)).toEqual(PARAGRAPHS)
  })

  it('maps run properties to marks and back', () => {
    for (const paragraph of PARAGRAPHS) {
      for (const run of paragraph.runs) {
        expect(marksToRunProps(runPropsToMarks(run.props))).toEqual(run.props)
      }
    }
    // Unknown or malformed marks are ignored rather than failing.
    expect(marksToRunProps({ bold: { value: true }, mystery: { value: 1 }, size: { value: 'big' } } as never)).toEqual({ bold: true })
  })

  it('merges concurrent typing in one paragraph', () => {
    const a = new Y.Doc()
    writeParagraphs(a.getXmlFragment('t'), [{ props: {}, runs: [{ kind: 'text', text: 'Hello world', props: {} }] }])
    const b = new Y.Doc()
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
    const textOf = (doc: Y.Doc) => (doc.getXmlFragment('t').get(0) as Y.XmlElement).get(0) as Y.XmlText
    textOf(a).insert(5, ', dear')
    textOf(b).format(0, 5, { bold: { value: true } })
    textOf(b).insert(11, '!')
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b))
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
    expect(readParagraphs(a.getXmlFragment('t'))).toEqual(readParagraphs(b.getXmlFragment('t')))
    const [merged] = readParagraphs(a.getXmlFragment('t'))
    expect(paragraphText(merged!)).toBe('Hello, dear world!')
    expect(merged!.runs[0]).toMatchObject({ props: { bold: true } })
    expect((merged!.runs[0] as { text: string }).text.startsWith('Hello')).toBe(true)
  })
})

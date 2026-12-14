import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { initializeDeck, PULPO_FIRST_SLIDE_ID, readParagraphs, writeParagraphs } from '@pulpo/office/presentation'
import { insertElements, textFragment } from './ops'
import { clearFragmentFormatting, elementFragments, formatFragments, fragmentText, setFragmentParagraphs } from './text-format'

function withText(text: string) {
  const doc = new Y.Doc()
  initializeDeck(doc)
  const [id] = insertElements(doc, PULPO_FIRST_SLIDE_ID, [{ type: 'shape', id: '', z: '', name: 'Box', xfrm: { x: 0, y: 0, w: 10, h: 10 } }])
  const fragment = textFragment(doc, { slideId: PULPO_FIRST_SLIDE_ID, elementId: id! })!
  writeParagraphs(fragment, text.split('\n').map((line) => ({ props: {}, runs: [{ kind: 'text' as const, text: line, props: {} }] })))
  return { doc, id: id!, fragment }
}

describe('formatting whole shapes', () => {
  it('sets marks on all the text and the ends of paragraphs, and clears them', () => {
    const { doc, id, fragment } = withText('One\nTwo')
    const fragments = elementFragments(doc, PULPO_FIRST_SLIDE_ID, [id])
    expect(fragments).toHaveLength(1)
    formatFragments(doc, fragments, { bold: { value: true }, size: { value: 2400 } })
    let paragraphs = readParagraphs(fragment)
    expect(paragraphs.every((paragraph) => paragraph.runs.every((run) => run.props.bold && run.props.size === 2400))).toBe(true)
    expect(paragraphs[0]!.endProps).toMatchObject({ bold: true, size: 2400 })
    clearFragmentFormatting(doc, fragments)
    paragraphs = readParagraphs(fragment)
    expect(paragraphs[0]!.runs[0]!.props.bold).toBeUndefined()
    expect(fragmentText(fragment)).toBe('One\nTwo')
  })

  it('sets paragraph properties on every paragraph', () => {
    const { doc, id, fragment } = withText('One\nTwo')
    setFragmentParagraphs(doc, elementFragments(doc, PULPO_FIRST_SLIDE_ID, [id]), { align: 'ctr' })
    expect(readParagraphs(fragment).map((paragraph) => paragraph.props.align)).toEqual(['ctr', 'ctr'])
  })
})

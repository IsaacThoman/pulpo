/**
 * Formatting whole text bodies in Yjs, for when shapes are selected but not being typed in
 * (Ctrl+B on a selected shape bolds all its text, as in PowerPoint and Google Slides). Marks are
 * written as y-tiptap writes them (`./text/` edits the same fragments through TipTap), so the
 * result is identical to formatting the same text in the editor.
 */
import * as Y from 'yjs'
import {
  cellKey, marksToRunProps, paragraphFromAttrs, readParagraphs, SLIDE_TEXT_MARKS, SLIDE_TEXT_NODES,
  type ParaProps, type Paragraph, type RunProps, type SlideElement, type SlideTextMarkName,
} from '@pulpo/office/presentation'
import { elementsOf, slideMap, transact } from './ops'

/** A mark's full attributes (y-tiptap stores every attribute), or null to remove the mark. */
export type MarkPatch = Partial<Record<SlideTextMarkName, Record<string, unknown> | null>>

export function fullMark(name: SlideTextMarkName, attrs: Record<string, unknown>): Record<string, unknown> {
  return { ...SLIDE_TEXT_MARKS[name], ...attrs }
}

/** The text fragments of elements: a shape's text, or every cell of a table. */
export function elementFragments(doc: Y.Doc, slideId: string, ids: readonly string[]): Y.XmlFragment[] {
  const slide = slideMap(doc, slideId)
  if (!slide) return []
  const elements = elementsOf(slide)
  const out: Y.XmlFragment[] = []
  const visit = (map: Y.Map<unknown>) => {
    const text = map.get('text')
    if (text instanceof Y.XmlFragment) out.push(text)
    const cells = map.get('cells')
    if (cells instanceof Y.Map) for (const cell of cells.values()) if (cell instanceof Y.Map && cell.get('text') instanceof Y.XmlFragment) out.push(cell.get('text') as Y.XmlFragment)
    const children = map.get('children')
    if (children instanceof Y.Map) for (const child of children.values()) if (child instanceof Y.Map) visit(child)
  }
  for (const id of ids) {
    const map = elements.get(id)
    if (map instanceof Y.Map) visit(map)
  }
  return out
}

function paragraphs(fragment: Y.XmlFragment): Y.XmlElement[] {
  return fragment.toArray().filter((child): child is Y.XmlElement => child instanceof Y.XmlElement && child.nodeName === SLIDE_TEXT_NODES.paragraph)
}

/** Applies marks to all the text of the fragments (and to how empty paragraphs start typing). */
export function formatFragments(doc: Y.Doc, fragments: readonly Y.XmlFragment[], patch: MarkPatch): void {
  if (!fragments.length) return
  const attributes: Record<string, unknown> = {}
  for (const [name, value] of Object.entries(patch)) attributes[name] = value === null ? null : fullMark(name as SlideTextMarkName, value!)
  const endPatch = marksToRunProps(Object.fromEntries(Object.entries(attributes).filter(([, value]) => value !== null)) as Record<string, Record<string, unknown>>)
  const cleared = Object.entries(patch).filter(([, value]) => value === null).map(([name]) => name)
  transact(doc, () => {
    for (const fragment of fragments) {
      for (const paragraph of paragraphs(fragment)) {
        for (const child of paragraph.toArray()) if (child instanceof Y.XmlText && child.length) child.format(0, child.length, attributes)
        const end = (paragraph.getAttribute('endProps') as unknown as RunProps | undefined) ?? {}
        const next: Record<string, unknown> = { ...end, ...endPatch }
        for (const name of cleared) for (const key of MARK_PROPS[name as SlideTextMarkName] ?? []) delete next[key]
        if (Object.keys(next).length) paragraph.setAttribute('endProps', next as unknown as string)
        else if (paragraph.hasAttribute('endProps')) paragraph.removeAttribute('endProps')
      }
    }
  })
}

/** The run properties each mark carries (to clear them from `endProps`). */
const MARK_PROPS: Partial<Record<SlideTextMarkName, (keyof RunProps)[]>> = {
  bold: ['bold'], italic: ['italic'], underline: ['underline'], strike: ['strike'], font: ['latin', 'ea', 'cs', 'sym'], size: ['size'],
  color: ['fill'], highlight: ['highlight'], baseline: ['baseline'], spacing: ['spacing'], caps: ['caps'], link: ['link'],
}

/** Sets paragraph attributes (alignment, spacing, bullets, level…) on every paragraph of the fragments. */
export function setFragmentParagraphs(doc: Y.Doc, fragments: readonly Y.XmlFragment[], patch: Partial<ParaProps> | ((props: ParaProps, index: number) => Partial<ParaProps>)): void {
  if (!fragments.length) return
  transact(doc, () => {
    for (const fragment of fragments) {
      paragraphs(fragment).forEach((paragraph, index) => {
        const current = paragraphFromAttrs(paragraph.getAttributes() as Record<string, unknown>).props
        const values = typeof patch === 'function' ? patch(current, index) : patch
        for (const [key, value] of Object.entries(values)) {
          if (value === undefined || value === null) {
            if (paragraph.hasAttribute(key)) paragraph.removeAttribute(key)
          } else paragraph.setAttribute(key, value as string)
        }
      })
    }
  })
}

/** Removes run formatting (keeps links and languages), as "Clear formatting" does. */
export function clearFragmentFormatting(doc: Y.Doc, fragments: readonly Y.XmlFragment[]): void {
  const patch: MarkPatch = {}
  for (const name of Object.keys(SLIDE_TEXT_MARKS) as SlideTextMarkName[]) if (name !== 'link' && name !== 'lang' && name !== 'extra') patch[name] = null
  formatFragments(doc, fragments, patch)
}

/** The first paragraph and run of an element's text, for showing a selected shape's formatting. */
export function firstParagraph(element: SlideElement | undefined): Paragraph | undefined {
  if (!element) return undefined
  if (element.type === 'shape') return element.text?.paragraphs[0]
  if (element.type === 'table') return element.rows[0]?.cells[0]?.text.paragraphs[0]
  return undefined
}

/** Plain text of a fragment (for copying a shape's text). */
export function fragmentText(fragment: Y.XmlFragment): string {
  return readParagraphs(fragment).map((paragraph) => paragraph.runs.map((run) => (run.kind === 'break' ? '\n' : run.text)).join('')).join('\n')
}

export { cellKey }

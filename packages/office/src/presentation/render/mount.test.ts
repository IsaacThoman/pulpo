// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { createInitialDeck } from '../initial.js'
import type { ShapeElement } from '../model.js'
import { mountSlide } from './mount.js'
import { h, s, SVG_NS, toDom } from './vnode.js'

describe('DOM output', () => {
  it('creates SVG in the SVG namespace, HTML in HTML, and refuses unsafe attributes', () => {
    const node = toDom(h('div', { onclick: 'x()', 'data-a': '1' }, { color: 'red' }, [
      s('svg', { width: 10 }, [s('path', { d: 'M0 0' }), s('image', { href: 'javascript:alert(1)' })]),
      'text',
    ]), document) as HTMLElement
    expect(node.namespaceURI).toBe('http://www.w3.org/1999/xhtml')
    expect(node.getAttribute('onclick')).toBeNull()
    expect(node.getAttribute('data-a')).toBe('1')
    expect(node.style.color).toBe('red')
    const svg = node.firstChild as SVGElement
    expect(svg.namespaceURI).toBe(SVG_NS)
    expect((svg.firstChild as Element).namespaceURI).toBe(SVG_NS)
    expect((svg.lastChild as Element).hasAttribute('href')).toBe(false)
    expect(node.lastChild!.textContent).toBe('text')
  })
})

describe('mounting a slide', () => {
  it('draws into a container, scales it, redraws, and cleans up', () => {
    const deck = createInitialDeck()
    const container = document.createElement('div')
    document.body.append(container)
    const mounted = mountSlide(container, deck, deck.slides[0]!, { scale: 0.25, placeholderPrompt: () => 'Prompt' })
    const slide = container.querySelector<HTMLElement>('[data-slide]')!
    expect(slide.getAttribute('data-slide')).toBe(deck.slides[0]!.id)
    expect(slide.style.transform).toBe('scale(0.25)')
    expect(mounted.element.style.width).toBe('320px')
    expect(mounted.element.style.height).toBe('180px')
    expect(container.textContent).toBe('PromptPrompt')

    const next = structuredClone(deck.slides[0]!)
    ;(next.elements[0] as ShapeElement).text = { body: {}, listStyle: [], paragraphs: [{ props: {}, runs: [{ kind: 'text', text: 'Hello', props: {} }] }] }
    mounted.update(deck, next)
    expect(container.querySelector('[data-text-for="2"]')!.textContent).toBe('Hello')

    mounted.setScale(0.5)
    expect(mounted.element.style.width).toBe('640px')
    mounted.destroy()
    expect(container.childElementCount).toBe(0)
  })
})

import { PRESENTATION_LAYOUT, paragraphText, presentationText, writeParagraphs, type AssetRef, type Slide } from '@pulpo/office/presentation'
import { mountSlide, px, renderSlide, toDom, type MountedSlide } from '@pulpo/office/presentation/render'
import { DeckStore } from '../../web/src/features/office/presentation/model/deck-store'
import * as ops from '../../web/src/features/office/presentation/model/ops'
import { createUndoManager } from '../../web/src/features/office/presentation/model/undo'
import { createSlideTextEditor, placeCaret } from '../../web/src/features/office/presentation/text/editor'
import { shapeTextContext } from '../../web/src/features/office/presentation/text/style-context'
import { root, runPage } from './runtime'
import './presentation.css'

runPage('presentation', PRESENTATION_LAYOUT.schemaVersion, (replica) => {
  const { doc, init, post } = replica
  const store = new DeckStore(doc)
  let slideId = store.getSnapshot().slides[0]?.id ?? ''
  let presenting = false
  let mounted: MountedSlide | undefined
  let editing: ReturnType<typeof createSlideTextEditor> | undefined
  let selected = ''
  let disposed = false
  let frame = 0
  const undo = createUndoManager(doc, () => ({ slideId, selection: [] }), (place) => { if (place.slideId) go(place.slideId) })
  const urls = new Map<string, string | undefined>()
  const thumbnails = new Map<string, Slide>()
  let thumbnailTimer = 0
  function assetUrl({ sha256 }: AssetRef) {
    if (!urls.has(sha256)) {
      urls.set(sha256, undefined)
      void replica.asset(sha256).then((url) => {
        if (disposed) return
        urls.set(sha256, url)
        thumbnails.clear()
        refresh()
      }).catch(() => undefined)
    }
    return urls.get(sha256)
  }
  // Draw one small preview at a time, only when that slide's immutable snapshot changes.
  function preview() {
    if (disposed || thumbnailTimer || presenting) return
    const deck = store.getSnapshot()
    const slide = deck.slides.find((item) => thumbnails.get(item.id) !== item)
    if (!slide) return
    thumbnailTimer = window.setTimeout(() => {
      thumbnailTimer = 0
      thumbnails.set(slide.id, slide)
      const { node, width, height } = renderSlide(deck, slide, { assetUrl })
      const xml = new XMLSerializer().serializeToString(toDom(node, document))
      const image = new Image()
      image.onload = () => {
        if (disposed || thumbnails.get(slide.id) !== slide) return
        const canvas = document.createElement('canvas')
        canvas.width = 160
        canvas.height = Math.round(160 * height / width)
        try {
          canvas.getContext('2d')?.drawImage(image, 0, 0, canvas.width, canvas.height)
          post({ type: 'thumbnail', session: init.session, id: slide.id, uri: canvas.toDataURL('image/jpeg', 0.78) })
        } catch { /* WebKit can forbid canvas reads for foreignObject. The tab retains its title. */ }
      }
      image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><foreignObject width="100%" height="100%">${xml}</foreignObject></svg>`)
      preview()
    }, 120)
  }
  function report() {
    const deck = store.getSnapshot()
    const slide = deck.slides.find((item) => item.id === slideId)
    replica.state({
      kind: 'presentation', slideId, presenting, editable: init.editable && !presenting,
      slides: deck.slides.map((item, i) => {
        const shape = item.elements.find((el) => el.type === 'shape' && el.text?.paragraphs.length)
        const title = shape?.type === 'shape' && shape.text?.paragraphs[0] ? paragraphText(shape.text.paragraphs[0]) : ''
        return { id: item.id, name: title.slice(0, 72) || 'Slide ' + (i + 1), hidden: item.hidden }
      }),
      layouts: ops.sortedLayouts(deck).map(({ id, name, type }) => ({ id, name: name || type || 'Slide' })),
      notes: slide?.notes?.paragraphs.map(paragraphText).join('\n') ?? '',
      active: ['bold', 'italic', 'underline', 'strike'].filter((key) => editing?.isActive(key)),
      disabled: [...(undo.canUndo() ? [] : ['undo']), ...(undo.canRedo() ? [] : ['redo'])],
    }, Boolean(editing?.isFocused))
  }
  function endText() {
    editing?.destroy()
    editing = undefined
    selected = ''
  }
  function draw() {
    const deck = store.getSnapshot()
    let slide = deck.slides.find((item) => item.id === slideId)
    if (!slide) { endText(); slide = deck.slides[0]; slideId = slide?.id ?? '' }
    if (editing && !slide?.elements.some((item) => item.id === selected)) endText()
    if (!editing) {
      mounted?.destroy()
      if (slide) {
        mounted = mountSlide(root, deck, slide, {
          assetUrl,
          placeholderPrompt: init.editable && !presenting ? (type) => /title/i.test(type) ? 'Tap to add title' : 'Tap to add text' : undefined,
        })
        resize()
      }
    }
    report()
    preview()
  }
  function resize() {
    const { cx, cy } = store.getSnapshot().size
    const space = presenting ? 0 : 20
    mounted?.setScale(Math.min((root.clientWidth - space) / px(cx), (root.clientHeight - space) / px(cy)))
  }
  function refresh() {
    if (!frame) frame = requestAnimationFrame(() => { frame = 0; draw() })
  }
  function go(id: string) { endText(); slideId = id; draw() }
  function present(on: boolean, start = slideId) {
    presenting = on
    root.classList.toggle('present', on)
    go(start)
    if (!on) post({ type: 'presentEnd', session: init.session })
  }
  function step(direction: number) {
    const slides = store.getSnapshot().slides.filter((item) => !presenting || !item.hidden)
    const next = slides[slides.findIndex((item) => item.id === slideId) + direction]
    if (next) go(next.id)
    else if (presenting && direction > 0) present(false)
  }
  function edit(elementId: string) {
    const deck = store.getSnapshot()
    const slide = deck.slides.find((item) => item.id === slideId)
    const shape = slide?.elements.find((item) => item.id === elementId)
    if (!slide || shape?.type !== 'shape') return
    endText()
    draw()
    const box = root.querySelector<HTMLElement>(`[data-element-id="${CSS.escape(elementId)}"]`)
    if (!box) return
    const fragment = ops.textFragment(doc, { slideId, elementId })
    if (!fragment) return
    const container = box.querySelector<HTMLElement>('[data-text-for]') ?? box
    container.replaceChildren()
    selected = elementId
    box.classList.add('selected')
    editing = createSlideTextEditor({
      element: container, fragment, getContext: () => shapeTextContext(deck, slide, shape, assetUrl),
      editable: true, ariaLabel: 'Slide text', onSelectionUpdate: report, onUpdate: report,
    })
    editing.on('focus', report).on('blur', report)
    placeCaret(editing)
  }
  let startX = 0
  let swiped = false
  function down(event: PointerEvent) { startX = event.clientX; swiped = false }
  function up(event: PointerEvent) {
    const delta = event.clientX - startX
    if (!editing && Math.abs(delta) > 45) { swiped = true; step(delta < 0 ? 1 : -1) }
  }
  function tap(event: MouseEvent) {
    if (swiped) return
    if (presenting) return step(event.clientX < root.clientWidth * 0.2 ? -1 : 1)
    if (!init.editable) return
    const box = (event.target as Element).closest<HTMLElement>('[data-element-id]')
    if (box?.dataset.elementId && box.dataset.elementId !== selected) edit(box.dataset.elementId)
    else if (!box) go(slideId)
  }
  root.addEventListener('pointerdown', down)
  root.addEventListener('pointerup', up)
  root.addEventListener('click', tap)
  window.addEventListener('resize', resize)
  store.subscribe(refresh)
  draw()
  return {
    destroy() {
      disposed = true
      endText()
      mounted?.destroy()
      undo.destroy()
      store.destroy()
      cancelAnimationFrame(frame)
      clearTimeout(thumbnailTimer)
      root.removeEventListener('pointerdown', down)
      root.removeEventListener('pointerup', up)
      root.removeEventListener('click', tap)
      window.removeEventListener('resize', resize)
    },
    receive(event) {
      if (event.type === 'present') return present(true, event.start)
      if (event.type === 'presentEnd') return present(false)
      if (event.type === 'editable') return go(slideId)
      if (event.type === 'export') return post({ type: 'export', requestId: event.requestId, session: init.session, data: presentationText(doc) })
      if (event.type !== 'command') return
      const { command, args } = event
      const deck = store.getSnapshot()
      const value = args?.value ?? ''
      if (command === 'slide' && args?.id) return go(args.id)
      if (!init.editable || presenting) return
      switch (command) {
        case 'undo': undo.undo(); break
        case 'redo': undo.redo(); break
        case 'addSlide': go(ops.addSlide(doc, deck, { layoutId: args?.id, afterId: slideId }) ?? slideId); break
        case 'duplicate': go(ops.duplicateSlides(doc, deck, [slideId])[0] ?? slideId); break
        case 'delete': {
          if (deck.slides.length <= 1) return replica.notice('Keep at least one slide.')
          const i = deck.slides.findIndex((item) => item.id === slideId)
          ops.deleteSlides(doc, [slideId])
          go((deck.slides[i + 1] ?? deck.slides[i - 1])!.id)
          break
        }
        case 'notes': {
          if (args?.id !== slideId) return
          const notes = ops.textFragment(doc, { slideId, notes: true })
          if (notes) ops.transact(doc, () => writeParagraphs(notes, value.split('\n').map((text) => ({ props: {}, runs: [{ kind: 'text', text, props: {} }] }))))
          break
        }
        case 'textBox': {
          const [id] = ops.insertElements(doc, slideId, [{
            type: 'shape', id: '', z: '', name: 'Text box', textBox: true, fill: { kind: 'none' },
            geometry: { kind: 'preset', name: 'rect' },
            xfrm: { x: Math.round(deck.size.cx / 4), y: Math.round(deck.size.cy / 3), w: Math.round(deck.size.cx / 2), h: 914400 },
            text: { body: { wrap: 'square' }, listStyle: [], paragraphs: [{ props: {}, runs: [] }] },
          }])
          if (id) edit(id)
          break
        }
        case 'image': {
          const image = args?.image
          if (!image || !Number.isFinite(image.width) || !Number.isFinite(image.height) || image.width <= 0 || image.height <= 0) return
          const { cx, cy } = deck.size
          const scale = Math.min(cx / image.width, cy / image.height) * 0.65
          const w = Math.round(image.width * scale), h = Math.round(image.height * scale)
          ops.insertElements(doc, slideId, [{
            type: 'picture', id: '', z: '', name: 'Photo', xfrm: { x: Math.round((cx - w) / 2), y: Math.round((cy - h) / 2), w, h },
            fill: { kind: 'image', image: { ...image, mime: image.mimeType }, stretch: { l: 0, t: 0, r: 0, b: 0 } },
          }])
          go(slideId)
          break
        }
        case 'bold': case 'italic': case 'strike': case 'underline': editing?.chain().focus().toggleMark(command).run(); break
        case 'fontSize': editing?.chain().focus().setMark('size', { value: Number(value) * 100 }).run(); break
        case 'color': editing?.chain().focus().setMark('color', { fill: { kind: 'solid', color: { kind: 'srgb', hex: value.replace(/^#/, '') } } }).run(); break
        case 'left': case 'center': case 'right': editing?.chain().focus().updateAttributes('paragraph', { align: { left: 'l', center: 'ctr', right: 'r' }[command] }).run(); break
      }
      report()
    },
  }
})

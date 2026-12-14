import { useEffect, useRef, useState } from 'react'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Button } from '@/components/ui/button'
import { ColorPicker } from '@/features/office/chrome/ColorPicker'
import { ui, uit } from '@/i18n/ui'
import { cn } from '@/lib/utils'
import { PaintBucket, Square } from 'lucide-react'
import {
  distributeColumns,
  insertEquation,
  insertTable,
  insertTableOfContents,
  insertText,
  removeLink,
  selectedImage,
  setCellAttributes,
  setLink,
  setTableAttributes,
  tableAtSelection,
  updateEquation,
  updateImage,
} from '../editor/commands'
import { renderLatex } from '../editor/node-views'
import type { DocumentController } from '../use-document-controller'
import { CheckField, Field, FormDialog, NumberField, SelectField } from './common'

/** Insert › Link (⌘K): the text and where it goes; Remove for an existing link. */
export function LinkDialog({ controller }: { controller: DocumentController }) {
  const { editor } = controller
  const existing = controller.formatting?.link ?? ''
  const selected = editor && !editor.state.selection.empty ? editor.state.doc.textBetween(editor.state.selection.from, editor.state.selection.to, ' ') : ''
  const [text, setText] = useState(selected)
  const [href, setHref] = useState(existing)
  if (!editor) return null
  const showText = editor.state.selection.empty && !existing
  return (
    <FormDialog
      title={existing ? ui("Edit link") : ui("Insert link")}
      onClose={controller.closeDialog}
      onSubmit={() => { setLink(editor, href, showText ? text : null); controller.closeDialog() }}
      submitLabel={ui("Apply")}
      submitDisabled={!href.trim()}
      footer={existing ? <Button type="button" variant="outline" className="mr-auto" onClick={() => { removeLink(editor); controller.closeDialog() }}>{ui("Remove link")}</Button> : undefined}
    >
      {showText && <Field label={ui("Text")}>{(id) => <Input id={id} value={text} onChange={(event) => setText(event.target.value)} />}</Field>}
      <Field label={ui("Link")}>{(id) => <Input id={id} value={href} autoFocus placeholder={ui("Paste a link or type a web address")} onChange={(event) => setHref(event.target.value)} />}</Field>
    </FormDialog>
  )
}

/** Format › Image options: size, text wrapping, alt text. */
export function ImageOptionsDialog({ controller, tab }: { controller: DocumentController; tab: 'size' | 'alt' }) {
  const { editor } = controller
  const image = editor ? selectedImage(editor) : null
  const attrs = image?.node.attrs ?? {}
  const [width, setWidth] = useState(String(Math.round((attrs.width as number | null) ?? 0) || ''))
  const [height, setHeight] = useState(String(Math.round((attrs.height as number | null) ?? 0) || ''))
  const [lock, setLock] = useState(true)
  const currentWrap = attrs.wrap === 'topAndBottom' ? 'break' : attrs.wrap ? 'wrap' : 'inline'
  const [wrap, setWrap] = useState<string>(currentWrap)
  const currentSide = (attrs.anchor as { horizontal?: { align?: string } } | null)?.horizontal?.align === 'right' ? 'right' : 'left'
  const [side, setSide] = useState<string>(currentSide)
  const [alt, setAlt] = useState((attrs.alt as string | null) ?? '')
  const [title, setTitle] = useState((attrs.title as string | null) ?? '')
  if (!editor || !image) return null
  const ratio = (attrs.height as number | null) && (attrs.width as number | null) ? (attrs.height as number) / (attrs.width as number) : 1
  const changeWidth = (value: string) => {
    setWidth(value)
    if (lock && Number(value) > 0) setHeight(String(Math.round(Number(value) * ratio)))
  }
  const changeHeight = (value: string) => {
    setHeight(value)
    if (lock && Number(value) > 0) setWidth(String(Math.round(Number(value) / ratio)))
  }
  const submit = () => {
    updateImage(editor, image.pos, {
      // Do not round imported fractional sizes or discard precise anchors on a metadata edit.
      ...(tab === 'size' && Number(width) > 0 && Number(width) !== Math.round(attrs.width) ? { width: Number(width) } : {}),
      ...(tab === 'size' && Number(height) > 0 && Number(height) !== Math.round(attrs.height) ? { height: Number(height) } : {}),
      ...(wrap !== currentWrap || side !== currentSide ? {
        wrap: wrap === 'inline' ? null : wrap === 'break' ? 'topAndBottom' : 'square',
        anchor: wrap === 'wrap' ? { horizontal: { relativeTo: 'column', align: side } } : null,
      } : {}),
      alt: alt.trim() || null,
      title: title.trim() || null,
    })
    controller.closeDialog()
  }
  return (
    <FormDialog title={tab === 'alt' ? ui("Alt text") : ui("Image options")} onClose={controller.closeDialog} onSubmit={submit}>
      {tab === 'size' && (
        <>
          <fieldset className="grid grid-cols-2 gap-4">
            <legend className="mb-2 text-sm font-medium">{ui("Size")}</legend>
            <NumberField label={ui("Width")} value={width} unit={ui("px")} min={1} step={1} onChange={changeWidth} />
            <NumberField label={ui("Height")} value={height} unit={ui("px")} min={1} step={1} onChange={changeHeight} />
            <CheckField label={ui("Lock aspect ratio")} checked={lock} onChange={setLock} />
          </fieldset>
          <fieldset className="grid grid-cols-2 gap-4">
            <legend className="mb-2 text-sm font-medium">{ui("Text wrapping")}</legend>
            <SelectField label={ui("Wrapping")} value={wrap} onChange={setWrap} options={[{ value: 'inline', label: ui("In line") }, { value: 'wrap', label: ui("Wrap text") }, { value: 'break', label: ui("Break text") }]} />
            {wrap === 'wrap' && <SelectField label={ui("Position")} value={side} onChange={setSide} options={[{ value: 'left', label: ui("Left") }, { value: 'right', label: ui("Right") }]} />}
          </fieldset>
          {wrap === 'wrap' && !controller.pageless && (
            <p className="text-sm text-muted-foreground">{ui("Text wraps around the image in pageless view and Word downloads. Print layout shows it in line.")}</p>
          )}
        </>
      )}
      <Field label={ui("Alt text")} hint={ui("Describe the image for people who use screen readers.")}>
        {(id) => <Textarea id={id} value={alt} onChange={(event) => setAlt(event.target.value)} rows={3} autoFocus={tab === 'alt'} />}
      </Field>
      {tab === 'alt' && <Field label={ui("Title")}>{(id) => <Input id={id} value={title} onChange={(event) => setTitle(event.target.value)} />}</Field>}
    </FormDialog>
  )
}

const CHARACTER_GROUPS: { id: string; characters: string }[] = [
  { id: 'symbols', characters: '©®™§¶†‡•·°±×÷≈≠≤≥∞√∑∏∫∂∆∇πΩµ‰′″‹›«»¿¡' },
  { id: 'arrows', characters: '←↑→↓↔↕⇐⇑⇒⇓⇔↩↪⤴⤵➔➜➤' },
  { id: 'currency', characters: '$€£¥₹₩₽₺₪₫฿¢₱₦₴' },
  { id: 'punctuation', characters: '–—…‘’“”‚„¦¨¯´¸ˆ˜' },
  { id: 'latin', characters: 'ÀÁÂÃÄÅÆÇÈÉÊËÌÍÎÏÑÒÓÔÕÖØÙÚÛÜÝßàáâãäåæçèéêëìíîïñòóôõöøùúûüýÿœŒ' },
  { id: 'greek', characters: 'αβγδεζηθικλμνξοπρστυφχψωΓΔΘΛΞΠΣΦΨΩ' },
  { id: 'emoji', characters: '😀😂😊😍🤔😎😢😡👍👎👏🙏💪🎉🔥⭐✅❌⚠️❤️💡📌📎📅✏️' },
]

function groupLabel(id: string): string {
  switch (id) {
    case 'symbols': return ui("Symbols")
    case 'arrows': return ui("Arrows")
    case 'currency': return ui("Currency")
    case 'punctuation': return ui("Punctuation")
    case 'latin': return ui("Latin letters")
    case 'greek': return ui("Greek letters")
    default: return ui("Emoji")
  }
}

/** Insert › Special characters: symbols, arrows, letters, emoji. */
export function SpecialCharactersDialog({ controller }: { controller: DocumentController }) {
  const [group, setGroup] = useState(CHARACTER_GROUPS[0]!.id)
  const { editor } = controller
  if (!editor) return null
  const characters = [...new Intl.Segmenter().segment(CHARACTER_GROUPS.find((candidate) => candidate.id === group)!.characters)].map((part) => part.segment)
  return (
    <FormDialog title={ui("Special characters")} onClose={controller.closeDialog}>
      <SelectField label={ui("Category")} value={group} onChange={setGroup} options={CHARACTER_GROUPS.map((candidate) => ({ value: candidate.id, label: groupLabel(candidate.id) }))} />
      <div role="group" aria-label={groupLabel(group)} className="grid grid-cols-8 gap-1">
        {characters.map((character) => (
          <button
            key={character}
            type="button"
            aria-label={character}
            title={`U+${character.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`}
            onClick={() => { insertText(editor, character); controller.closeDialog() }}
            className="grid h-9 place-items-center rounded-md border text-lg hover:bg-accent"
          >
            {character}
          </button>
        ))}
      </div>
    </FormDialog>
  )
}

const EQUATION_SNIPPETS = ['\\frac{a}{b}', 'x^{2}', 'x_{i}', '\\sqrt{x}', '\\sum_{i=1}^{n}', '\\int_{a}^{b}', '\\alpha', '\\beta', '\\pi', '\\infty', '\\leq', '\\geq', '\\neq', '\\times', '\\pm', '\\rightarrow']

/** Insert › Equation, or editing one (double-click): TeX with a live preview. */
export function EquationDialog({ controller, pos, display }: { controller: DocumentController; pos: number | null; display: boolean }) {
  const { editor } = controller
  const existing = pos !== null && editor ? editor.state.doc.nodeAt(pos) : null
  const [latex, setLatex] = useState((existing?.attrs.latex as string | undefined) ?? '')
  const [block, setBlock] = useState(existing ? existing.type.name === 'blockMath' : display)
  const preview = useRef<HTMLDivElement>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (preview.current) renderLatex(preview.current, latex, block, ui("The preview appears here."))
  }, [latex, block])
  if (!editor) return null
  const submit = () => {
    if (existing && pos !== null) updateEquation(editor, pos, latex)
    else if (latex.trim()) insertEquation(editor, latex, block)
    controller.closeDialog()
  }
  const add = (snippet: string) => {
    const element = field.current
    const start = element?.selectionStart ?? latex.length
    const end = element?.selectionEnd ?? latex.length
    setLatex(latex.slice(0, start) + snippet + latex.slice(end))
    window.setTimeout(() => { element?.focus(); element?.setSelectionRange(start + snippet.length, start + snippet.length) })
  }
  return (
    <FormDialog title={existing ? ui("Edit equation") : ui("Insert equation")} onClose={controller.closeDialog} onSubmit={submit} submitLabel={existing ? ui("Save") : ui("Insert")} submitDisabled={!existing && !latex.trim()}>
      <div className="flex flex-wrap gap-1">
        {EQUATION_SNIPPETS.map((snippet) => (
          <button key={snippet} type="button" onClick={() => add(snippet)} className="rounded border px-1.5 py-0.5 font-mono text-xs hover:bg-accent" aria-label={uit`Insert ${snippet}`}>{snippet}</button>
        ))}
      </div>
      <Field label={ui("TeX")}>{(id) => <Textarea id={id} ref={field} value={latex} autoFocus rows={3} className="font-mono text-sm" onChange={(event) => setLatex(event.target.value)} />}</Field>
      <div ref={preview} aria-live="polite" className="min-h-12 overflow-x-auto rounded-md border bg-white p-3 text-black" />
      {!existing && <CheckField label={ui("On its own line")} checked={block} onChange={setBlock} />}
    </FormDialog>
  )
}

/** Insert › Table, or Format › Table › Table properties inside a table. */
export function TableDialog({ controller }: { controller: DocumentController }) {
  const { editor } = controller
  const table = editor && controller.dialog?.kind === 'table-properties' ? tableAtSelection(editor) : null
  const [rows, setRows] = useState('3')
  const [cols, setCols] = useState('3')
  const [focused, setFocused] = useState(0)
  const [hover, setHover] = useState<[number, number] | null>(null)
  const [background, setBackground] = useState<string | null>(null)
  const cell = editor?.isActive('tableHeader') ? editor.getAttributes('tableHeader') : editor?.getAttributes('tableCell')
  const [verticalAlign, setVerticalAlign] = useState<string | null>(null)
  const [borderStyle, setBorderStyle] = useState('')
  const [borderWidth, setBorderWidth] = useState('1')
  const [borderColor, setBorderColor] = useState<string | null>(null)
  const [align, setAlign] = useState<string>((table?.node.attrs.align as string | null) ?? 'left')
  const [equal, setEqual] = useState(false)
  if (!editor) return null
  if (!table) {
    const submit = (r = Number(rows), c = Number(cols)) => {
      if (r > 0 && c > 0) insertTable(editor, Math.min(r, 100), Math.min(c, 30))
      controller.closeDialog()
    }
    return (
      <FormDialog title={ui("Insert table")} onClose={controller.closeDialog} onSubmit={() => submit()} submitLabel={ui("Insert")}>
        <div className="grid justify-items-center gap-2">
          <div role="grid" aria-label={ui("Table size")} className="grid gap-0.5" onMouseLeave={() => setHover(null)} onBlur={() => setHover(null)}>
            {Array.from({ length: 8 }, (_, y) => (
              <div key={y} role="row" className="grid grid-cols-10 gap-0.5">
                {Array.from({ length: 10 }, (_, x) => {
                  const index = y * 10 + x
                  const lit = y < (hover?.[0] ?? Number(rows)) && x < (hover?.[1] ?? Number(cols))
                  return (
                    <div key={x} role="gridcell" aria-selected={lit}>
                      <button
                        type="button"
                        tabIndex={focused === index ? 0 : -1}
                        aria-label={uit`${x + 1} × ${y + 1}`}
                        onMouseEnter={() => setHover([y + 1, x + 1])}
                        onFocus={() => { setFocused(index); setHover([y + 1, x + 1]) }}
                        onKeyDown={(event) => {
                          const delta = { ArrowRight: x < 9 ? 1 : 0, ArrowLeft: x ? -1 : 0, ArrowUp: y ? -10 : 0, ArrowDown: y < 7 ? 10 : 0 }[event.key]
                          if (delta === undefined) return
                          event.preventDefault()
                          event.currentTarget.closest('[role=grid]')?.querySelectorAll('button')[index + delta]?.focus()
                        }}
                        onClick={() => submit(y + 1, x + 1)}
                        className={cn('block size-5 rounded-sm border focus-visible:ring-2 focus-visible:ring-ring sm:size-6', lit ? 'border-primary bg-primary/20' : 'border-border')}
                      />
                    </div>
                  )
                })}
              </div>
            ))}
          </div>
          <p className="text-sm text-muted-foreground tabular-nums" aria-live="polite">{hover ? uit`${hover[1]} × ${hover[0]}` : uit`${cols} × ${rows}`}</p>
        </div>
        <div className="grid grid-cols-2 gap-4">
          <NumberField label={ui("Columns")} value={cols} min={1} max={30} step={1} onChange={setCols} />
          <NumberField label={ui("Rows")} value={rows} min={1} max={100} step={1} onChange={setRows} />
        </div>
      </FormDialog>
    )
  }
  const submit = () => {
    const border = { style: borderStyle, width: Number(borderWidth), color: borderColor }
    const patch = {
      ...(verticalAlign !== null ? { verticalAlign: verticalAlign === 'top' ? null : verticalAlign } : {}),
      ...(background !== null ? { backgroundColor: background || null } : {}),
      ...(borderStyle ? { borders: { top: border, right: border, bottom: border, left: border } } : {}),
    }
    if (Object.keys(patch).length) setCellAttributes(editor, patch)
    if (align !== (table.node.attrs.align ?? 'left')) setTableAttributes(editor, { align: align === 'left' ? null : align })
    if (equal) {
      const element = editor.view.nodeDOM(table.pos)
      if (element instanceof HTMLElement) distributeColumns(editor, element.clientWidth)
    }
    controller.closeDialog()
  }
  return (
    <FormDialog title={ui("Table properties")} onClose={controller.closeDialog} onSubmit={submit}>
      <div className="grid grid-cols-2 gap-4">
        <div className="grid gap-1.5">
          <span className="text-sm font-medium">{ui("Cell background color")}</span>
          <ColorPicker label={ui("Cell background color")} icon={<PaintBucket />} value={background ?? cell?.backgroundColor ?? null} onChange={(color) => setBackground(color ?? '')} resetLabel={ui("None")} />
        </div>
        <SelectField label={ui("Cell vertical alignment")} value={verticalAlign ?? cell?.verticalAlign ?? 'top'} onChange={setVerticalAlign} options={[{ value: 'top', label: ui("Top") }, { value: 'middle', label: ui("Middle") }, { value: 'bottom', label: ui("Bottom") }]} />
        <SelectField label={ui("Cell borders")} value={borderStyle} onChange={setBorderStyle} options={[
          { value: '', label: ui("Keep existing") }, { value: 'none', label: ui("None") },
          { value: 'single', label: ui("Solid") }, { value: 'dashed', label: ui("Dashed") },
          { value: 'dotted', label: ui("Dotted") }, { value: 'double', label: ui("Double") },
        ]} />
        <SelectField label={ui("Table alignment")} value={align} onChange={setAlign} options={[{ value: 'left', label: ui("Left") }, { value: 'center', label: ui("Center") }, { value: 'right', label: ui("Right") }]} />
        {borderStyle && borderStyle !== 'none' && <>
          <div className="grid gap-1.5">
            <span className="text-sm font-medium">{ui("Border color")}</span>
            <ColorPicker label={ui("Border color")} icon={<Square />} value={borderColor} onChange={setBorderColor} resetLabel={ui("Automatic")} />
          </div>
          <SelectField label={ui("Border width")} value={borderWidth} onChange={setBorderWidth} options={[0.5, 1, 1.5, 2, 3, 4, 6].map((width) => ({ value: String(width), label: `${width} ${ui("pt")}` }))} />
        </>}
      </div>
      <CheckField label={ui("Make columns the same width")} checked={equal} onChange={setEqual} />
    </FormDialog>
  )
}

/** Insert › Table of contents. */
export function TableOfContentsDialog({ controller }: { controller: DocumentController }) {
  const { editor } = controller
  const [pageNumbers, setPageNumbers] = useState(true)
  const [levels, setLevels] = useState('3')
  if (!editor) return null
  return (
    <FormDialog title={ui("Table of contents")} onClose={controller.closeDialog} onSubmit={() => { insertTableOfContents(editor, { pageNumbers, maxLevel: Number(levels) }); controller.closeDialog() }} submitLabel={ui("Insert")}>
      <div role="radiogroup" aria-label={ui("Style")} className="grid grid-cols-2 gap-2">
        {[true, false].map((value) => (
          <button key={String(value)} type="button" role="radio" aria-checked={pageNumbers === value} onClick={() => setPageNumbers(value)} className={cn('rounded-md border p-3 text-left text-sm', pageNumbers === value ? 'border-primary bg-primary/5' : 'hover:bg-accent')}>
            {value ? ui("With page numbers") : ui("With blue links")}
          </button>
        ))}
      </div>
      <SelectField label={ui("Show levels")} value={levels} onChange={setLevels} options={[{ value: '1', label: ui("Heading 1") }, { value: '2', label: ui("Headings 1–2") }, { value: '3', label: ui("Headings 1–3") }, { value: '6', label: ui("Headings 1–6") }]} />
    </FormDialog>
  )
}

/** Insert › Date: today in a few formats, as text. */
export function DateDialog({ controller }: { controller: DocumentController }) {
  const { editor } = controller
  if (!editor) return null
  const now = new Date()
  const formats = [
    now.toLocaleDateString(undefined, { dateStyle: 'long' }),
    now.toLocaleDateString(undefined, { dateStyle: 'medium' }),
    now.toLocaleDateString(undefined, { dateStyle: 'short' }),
    now.toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }),
    new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10),
  ]
  return (
    <FormDialog title={ui("Insert date")} onClose={controller.closeDialog}>
      <div className="grid gap-1">
        {[...new Set(formats)].map((format) => (
          <button key={format} type="button" onClick={() => { insertText(editor, format); controller.closeDialog() }} className="rounded-md px-3 py-2 text-left text-sm hover:bg-accent">{format}</button>
        ))}
      </div>
    </FormDialog>
  )
}

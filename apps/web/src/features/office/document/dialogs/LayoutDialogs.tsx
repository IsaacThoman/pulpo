import { useState } from 'react'
import {
  DEFAULT_SECTION_ID,
  effectiveParagraphProps,
  PAGE_SIZES,
  pageSetupFor,
  pageSizeName,
  resolveSections,
  sectionSetup,
  updateDocumentSettings,
  type LineSpacingRule,
  type PageOrientation,
  type PageSizeName,
} from '@pulpo/office/document'
import { ui } from '@/i18n/ui'
import { cn } from '@/lib/utils'
import { sectionAt, updateSections } from '../editor/commands'
import { paragraphAtCursor, setParagraphAttributes } from '../editor/formatting'
import { transactLocal } from '../editor/model'
import { bodyBlocks } from '../editor/pagination'
import type { DocumentController } from '../use-document-controller'
import { CheckField, FormDialog, NumberField, SelectField } from './common'
import { fromUnit, lengthUnit, toUnit } from './units'

function pageSizeLabel(name: PageSizeName): string {
  switch (name) {
    case 'letter': return ui("Letter (8.5\" × 11\")")
    case 'legal': return ui("Legal (8.5\" × 14\")")
    case 'a4': return ui("A4 (21 × 29.7 cm)")
    case 'a5': return ui("A5 (14.8 × 21 cm)")
    case 'a3': return ui("A3 (29.7 × 42 cm)")
    case 'b5': return ui("B5 (17.6 × 25 cm)")
    case 'executive': return ui("Executive (7.25\" × 10.5\")")
    case 'tabloid': return ui("Tabloid (11\" × 17\")")
    case 'statement': return ui("Statement (5.5\" × 8.5\")")
    case 'b4': return ui("B4 (25 × 35.3 cm)")
  }
}

/** File › Page setup: pages or pageless, orientation, paper size, margins, for one section or all. */
export function PageSetupDialog({ controller }: { controller: DocumentController }) {
  const { editor, model, runtime } = controller
  const unit = lengthUnit()
  const sectionId = editor ? sectionAt(editor.state.doc, editor.state.selection.from) : DEFAULT_SECTION_ID
  const sections = model && editor ? resolveSections(model.sections, bodyBlocks(editor.state.doc)) : []
  const current = sections.find((section) => section.id === sectionId) ?? sectionSetup(model?.sections[DEFAULT_SECTION_ID])
  const [pageless, setPageless] = useState(Boolean(model?.settings.pageless))
  const [scope, setScope] = useState<'all' | 'section'>('all')
  const [orientation, setOrientation] = useState<PageOrientation>(current.orientation)
  const [size, setSize] = useState<string>(pageSizeName(current.pageWidth, current.pageHeight) ?? 'custom')
  const [margins, setMargins] = useState({
    top: toUnit(current.marginTop, unit),
    bottom: toUnit(current.marginBottom, unit),
    left: toUnit(current.marginLeft, unit),
    right: toUnit(current.marginRight, unit),
  })
  if (!runtime || !model) return null
  const paper = size !== 'custom'
    ? pageSetupFor(size as PageSizeName, orientation)
    : orientation === current.orientation
      ? { orientation, pageWidth: current.pageWidth, pageHeight: current.pageHeight }
      : { orientation, pageWidth: current.pageHeight, pageHeight: current.pageWidth }
  const patch = {
    ...paper,
    marginTop: fromUnit(margins.top, unit) ?? current.marginTop,
    marginRight: fromUnit(margins.right, unit) ?? current.marginRight,
    marginBottom: fromUnit(margins.bottom, unit) ?? current.marginBottom,
    marginLeft: fromUnit(margins.left, unit) ?? current.marginLeft,
  }
  const invalidMargins = !pageless && (
    patch.marginLeft + patch.marginRight > paper.pageWidth - 72 ||
    patch.marginTop + patch.marginBottom > paper.pageHeight - 72
  )
  const submit = () => {
    const doc = runtime.doc
    const ids = scope === 'all' ? sections.map((section) => section.id).filter((id) => !id.includes('#')) : [sectionId]
    transactLocal(doc, () => {
      updateDocumentSettings(doc, { pageless: pageless || null })
    })
    if (!pageless) updateSections(doc, ids.length ? ids : [DEFAULT_SECTION_ID], patch)
    if (!pageless) controller.setView({ printLayout: true })
    controller.closeDialog()
  }
  const sizes = Object.keys(PAGE_SIZES) as PageSizeName[]
  return (
    <FormDialog title={ui("Page setup")} onClose={controller.closeDialog} onSubmit={submit} submitDisabled={invalidMargins}>
      <div role="radiogroup" aria-label={ui("Format")} className="grid grid-cols-2 gap-2">
        {([false, true] as const).map((value) => (
          <button
            key={String(value)}
            type="button"
            role="radio"
            aria-checked={pageless === value}
            onClick={() => setPageless(value)}
            className={cn('rounded-md border p-3 text-left text-sm', pageless === value ? 'border-primary bg-primary/5' : 'hover:bg-accent')}
          >
            <span className="block font-medium">{value ? ui("Pageless") : ui("Pages")}</span>
            <span className="block text-xs text-muted-foreground">{value ? ui("One continuous page, without page breaks, headers, or footers") : ui("Page setup, headers, footers, and page numbers")}</span>
          </button>
        ))}
      </div>
      <fieldset className={cn('grid min-w-0 gap-4', pageless && 'opacity-50')} disabled={pageless}>
        {sections.length > 1 && (
          <SelectField label={ui("Apply to")} value={scope} onChange={(value) => setScope(value as 'all' | 'section')} options={[{ value: 'all', label: ui("Whole document") }, { value: 'section', label: ui("This section") }]} />
        )}
        <div className="grid grid-cols-2 gap-4">
          <SelectField label={ui("Orientation")} value={orientation} onChange={(value) => setOrientation(value as PageOrientation)} options={[{ value: 'portrait', label: ui("Portrait") }, { value: 'landscape', label: ui("Landscape") }]} />
          <SelectField
            label={ui("Paper size")}
            value={size}
            onChange={setSize}
            options={[...sizes.map((name) => ({ value: name, label: pageSizeLabel(name) })), ...(size === 'custom' ? [{ value: 'custom', label: ui("Custom") }] : [])]}
          />
        </div>
        <fieldset className="grid grid-cols-2 gap-4">
          <legend className="mb-2 text-sm font-medium">{ui("Margins")}</legend>
          <NumberField label={ui("Top")} value={margins.top} unit={unit.label} min={0} step={unit.step} onChange={(top) => setMargins({ ...margins, top })} />
          <NumberField label={ui("Bottom")} value={margins.bottom} unit={unit.label} min={0} step={unit.step} onChange={(bottom) => setMargins({ ...margins, bottom })} />
          <NumberField label={ui("Left")} value={margins.left} unit={unit.label} min={0} step={unit.step} onChange={(left) => setMargins({ ...margins, left })} />
          <NumberField label={ui("Right")} value={margins.right} unit={unit.label} min={0} step={unit.step} onChange={(right) => setMargins({ ...margins, right })} />
        </fieldset>
        {invalidMargins && <p role="alert" className="text-sm text-destructive">{ui("Reduce the margins to leave room for document text.")}</p>}
      </fieldset>
    </FormDialog>
  )
}

type Special = 'none' | 'firstLine' | 'hanging'

/** Format › Custom spacing and Indentation options: one paragraph dialog. */
export function ParagraphDialog({ controller }: { controller: DocumentController }) {
  const { editor, model } = controller
  const unit = lengthUnit()
  const paragraph = editor ? paragraphAtCursor(editor.state) : null
  const props = paragraph && model ? effectiveParagraphProps(model.styles, paragraph.attrs) : {}
  const firstLine = props.indentFirstLine ?? 0
  const [left, setLeft] = useState(toUnit(props.indentLeft ?? 0, unit))
  const [right, setRight] = useState(toUnit(props.indentRight ?? 0, unit))
  const [special, setSpecial] = useState<Special>(firstLine > 0 ? 'firstLine' : firstLine < 0 ? 'hanging' : 'none')
  const [by, setBy] = useState(toUnit(Math.abs(firstLine) || 36, unit))
  const [rule, setRule] = useState<LineSpacingRule>(props.lineSpacingRule ?? 'auto')
  const [spacing, setSpacing] = useState(String(props.lineSpacing ?? 1.15))
  const [before, setBefore] = useState(String(props.spaceBefore ?? 0))
  const [after, setAfter] = useState(String(props.spaceAfter ?? 0))
  const [keepWithNext, setKeepWithNext] = useState(Boolean(props.keepWithNext))
  const [keepLines, setKeepLines] = useState(Boolean(props.keepLines))
  const [breakBefore, setBreakBefore] = useState(Boolean(props.pageBreakBefore))
  if (!editor) return null
  const submit = () => {
    const amount = fromUnit(by, unit) ?? 0
    const lineSpacing = Number(spacing.replace(',', '.'))
    setParagraphAttributes(editor, {
      indentLeft: fromUnit(left, unit),
      indentRight: fromUnit(right, unit),
      indentFirstLine: special === 'none' ? null : special === 'firstLine' ? amount : -amount,
      lineSpacing: Number.isFinite(lineSpacing) && lineSpacing > 0 ? lineSpacing : null,
      lineSpacingRule: rule === 'auto' ? null : rule,
      spaceBefore: Number(before) >= 0 ? Number(before) : null,
      spaceAfter: Number(after) >= 0 ? Number(after) : null,
      keepWithNext: keepWithNext || null,
      keepLines: keepLines || null,
      pageBreakBefore: breakBefore || null,
    })
    controller.closeDialog()
  }
  return (
    <FormDialog title={ui("Paragraph settings")} onClose={controller.closeDialog} onSubmit={submit}>
      <fieldset className="grid grid-cols-2 gap-4">
        <legend className="mb-2 text-sm font-medium">{ui("Indentation")}</legend>
        <NumberField label={ui("Left")} value={left} unit={unit.label} step={unit.step} onChange={setLeft} />
        <NumberField label={ui("Right")} value={right} unit={unit.label} step={unit.step} onChange={setRight} />
        <SelectField label={ui("Special indent")} value={special} onChange={(value) => setSpecial(value as Special)} options={[{ value: 'none', label: ui("None") }, { value: 'firstLine', label: ui("First line") }, { value: 'hanging', label: ui("Hanging") }]} />
        {special !== 'none' && <NumberField label={ui("By")} value={by} unit={unit.label} min={0} step={unit.step} onChange={setBy} />}
      </fieldset>
      <fieldset className="grid grid-cols-2 gap-4">
        <legend className="mb-2 text-sm font-medium">{ui("Spacing")}</legend>
        <SelectField label={ui("Line spacing")} value={rule} onChange={(value) => setRule(value as LineSpacingRule)} options={[{ value: 'auto', label: ui("Multiple") }, { value: 'atLeast', label: ui("At least") }, { value: 'exact', label: ui("Exactly") }]} />
        <NumberField label={rule === 'auto' ? ui("Lines") : ui("Points")} value={spacing} step={rule === 'auto' ? 0.05 : 1} min={0} onChange={setSpacing} unit={rule === 'auto' ? undefined : ui("pt")} />
        <NumberField label={ui("Before")} value={before} unit={ui("pt")} min={0} step={1} onChange={setBefore} />
        <NumberField label={ui("After")} value={after} unit={ui("pt")} min={0} step={1} onChange={setAfter} />
      </fieldset>
      <fieldset className="grid gap-2">
        <legend className="mb-2 text-sm font-medium">{ui("Pagination")}</legend>
        <CheckField label={ui("Keep with next")} checked={keepWithNext} onChange={setKeepWithNext} />
        <CheckField label={ui("Keep lines together")} checked={keepLines} onChange={setKeepLines} />
        <CheckField label={ui("Page break before")} checked={breakBefore} onChange={setBreakBefore} />
      </fieldset>
    </FormDialog>
  )
}

/** Format › Columns: the section's text columns (shown in downloads, PDFs, and print). */
export function ColumnsDialog({ controller }: { controller: DocumentController }) {
  const { editor, model, runtime } = controller
  const unit = lengthUnit()
  const sectionId = editor ? sectionAt(editor.state.doc, editor.state.selection.from) : DEFAULT_SECTION_ID
  const setup = sectionSetup(model?.sections[sectionId])
  const [columns, setColumns] = useState(setup.columns)
  const [space, setSpace] = useState(toUnit(setup.columnSpace, unit))
  const [separator, setSeparator] = useState(setup.columnSeparator)
  if (!runtime) return null
  const submit = () => {
    updateSections(runtime.doc, [sectionId], { columns, columnSpace: fromUnit(space, unit) ?? 36, columnSeparator: separator || null, columnWidths: null })
    controller.closeDialog()
  }
  return (
    <FormDialog title={ui("Columns")} description={ui("Columns show in downloads, PDFs, and when printed; the editor shows one column.")} onClose={controller.closeDialog} onSubmit={submit}>
      <div role="radiogroup" aria-label={ui("Presets")} className="flex gap-3">
        {[1, 2, 3].map((count) => (
          <button
            key={count}
            type="button"
            role="radio"
            aria-checked={columns === count}
            aria-label={count === 1 ? ui("One column") : count === 2 ? ui("Two columns") : ui("Three columns")}
            onClick={() => setColumns(count)}
            className={cn('flex h-20 w-16 gap-1 rounded-md border bg-white p-2', columns === count ? 'border-primary ring-2 ring-primary/30' : 'hover:bg-accent')}
          >
            {Array.from({ length: count }, (_, index) => (
              <span key={index} className="flex flex-1 flex-col gap-1">
                {Array.from({ length: 6 }, (_, line) => <span key={line} className="h-1 rounded bg-neutral-300" />)}
              </span>
            ))}
          </button>
        ))}
      </div>
      <div className="grid grid-cols-2 gap-4">
        <NumberField label={ui("Number of columns")} value={String(columns)} min={1} max={6} step={1} onChange={(value) => setColumns(Math.max(1, Math.min(6, Math.round(Number(value)) || 1)))} />
        <NumberField label={ui("Spacing")} value={space} unit={unit.label} min={0} step={unit.step} onChange={setSpace} />
      </div>
      <CheckField label={ui("Line between columns")} checked={separator} onChange={setSeparator} />
    </FormDialog>
  )
}

import { useId, useLayoutEffect, useRef, useState } from 'react'
import type { Deck } from '@pulpo/office/presentation'
import { presetGeometry, renderLayout, toDom } from '@pulpo/office/presentation/render'
import { DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { uit } from '@/i18n/ui'
import { cn } from '@/lib/utils'
import { layoutLabel, LINE_KINDS, lineLabel, SHAPE_GROUPS, shapeLabel, type LineKind } from '../catalog'
import { EMU_PER_PX } from '../model/geometry'
import { sortedLayouts } from '../model/ops'
import { placeholderPrompt } from '../stage/draw'

/** A slide layout drawn small, with its placeholders' prompts (the layout picker). */
export function LayoutCanvas({ deck, layoutId, className }: { deck: Deck; layoutId: string; className?: string }) {
  const box = useRef<HTMLDivElement>(null)
  const target = useRef<HTMLDivElement>(null)
  const prefix = useId().replace(/[^a-zA-Z0-9]/g, '')
  const [width, setWidth] = useState(0)
  const slideW = deck.size.cx / EMU_PER_PX
  const slideH = deck.size.cy / EMU_PER_PX
  const { themes, masters, layouts, size } = deck

  useLayoutEffect(() => {
    if (box.current) setWidth(box.current.clientWidth)
  }, [])

  useLayoutEffect(() => {
    const element = target.current
    if (!element) return
    try {
      const rendered = renderLayout(deck, layoutId, { placeholderPrompt, idPrefix: `l${prefix}-` })
      element.replaceChildren(toDom(rendered.node, element.ownerDocument))
    } catch {
      element.replaceChildren()
    }
    // oxlint-disable-next-line react/exhaustive-deps -- a layout drawing depends on the deck's look, not its slides
  }, [layoutId, themes, masters, layouts, size, prefix])

  return (
    <div ref={box} className={cn('relative w-full overflow-hidden rounded-[3px] bg-white ring-1 ring-border', className)} style={{ aspectRatio: `${deck.size.cx} / ${deck.size.cy}` }}>
      <div
        ref={target}
        aria-hidden="true"
        className="pointer-events-none absolute top-0 left-0"
        style={{ width: slideW, height: slideH, transform: `scale(${width ? width / slideW : 0})`, transformOrigin: '0 0' }}
      />
    </div>
  )
}

/** The layouts as menu items with pictures (New slide's menu, Layout's menu). */
export function LayoutMenuItems({ deck, current, onPick }: { deck: Deck; current?: string; onPick: (layoutId: string) => void }) {
  const layouts = sortedLayouts(deck)
  return (
    <div className="grid max-h-[28rem] w-[26rem] max-w-[calc(100vw-2rem)] grid-cols-3 gap-1 overflow-y-auto p-1" data-layout-picker="">
      {layouts.map((layout) => (
        <DropdownMenuItem
          key={layout.id}
          data-layout-id={layout.id}
          onSelect={() => onPick(layout.id)}
          className={cn('flex-col items-stretch gap-1 p-1.5', current === layout.id && 'bg-accent/60')}
        >
          <LayoutCanvas deck={deck} layoutId={layout.id} />
          <span className="truncate text-center text-xs">{layoutLabel(layout)}</span>
        </DropdownMenuItem>
      ))}
    </div>
  )
}

/** A preset shape's outline, for the gallery. */
export function ShapeIcon({ name, className }: { name: string; className?: string }) {
  const geometry = presetGeometry(name, 20, 20)
  return (
    <svg viewBox="-2 -2 24 24" className={cn('size-5', className)} aria-hidden="true">
      {geometry?.paths.map((path, index) => (
        <path key={index} d={path.d} fill={path.fill === 'none' ? 'none' : 'currentColor'} fillOpacity={path.fill === 'none' ? undefined : 0.12} stroke={path.stroke ? 'currentColor' : 'none'} strokeWidth={1.4} strokeLinejoin="round" />
      ))}
    </svg>
  )
}

/** Every preset shape by group, as a grid of menu items. */
export function ShapeMenuItems({ onPick }: { onPick: (name: string) => void }) {
  return (
    <div className="max-h-[28rem] w-[19rem] overflow-y-auto p-1" data-shape-picker="">
      {SHAPE_GROUPS.map((group, index) => (
        <div key={group.id}>
          {index > 0 && <DropdownMenuSeparator />}
          <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">{group.label()}</DropdownMenuLabel>
          <div className="grid grid-cols-9 gap-0.5 px-1 pb-1">
            {group.shapes.map((name) => (
              <DropdownMenuItem key={name} data-shape={name} aria-label={shapeLabel(name)} title={shapeLabel(name)} onSelect={() => onPick(name)} className="grid size-7 place-items-center p-0 [&_svg]:text-foreground">
                <ShapeIcon name={name} />
              </DropdownMenuItem>
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}

/** A line kind's picture. */
export function LineIcon({ kind, className }: { kind: LineKind; className?: string }) {
  const marker = (x: number, y: number, angle: number) => <path d="M0 -3.5 L6 0 L0 3.5 Z" fill="currentColor" transform={`translate(${x} ${y}) rotate(${angle})`} />
  return (
    <svg viewBox="0 0 24 24" className={cn('size-5', className)} aria-hidden="true" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round">
      {kind === 'elbow' ? <path d="M4 18 H12 V6 H17" /> : kind === 'curved' ? <path d="M4 18 C12 18 10 6 17 6" /> : <path d={kind === 'line' ? 'M4 20 L20 4' : 'M6 18 L16 8'} />}
      {kind === 'arrow' && marker(16, 8, -45)}
      {kind === 'doubleArrow' && <>{marker(16, 8, -45)}{marker(6, 18, 135)}</>}
      {(kind === 'elbow' || kind === 'curved') && marker(17, 6, 0)}
    </svg>
  )
}

export function LineMenuItems({ onPick }: { onPick: (kind: LineKind) => void }) {
  return LINE_KINDS.map((kind) => (
    <DropdownMenuItem key={kind} data-line-kind={kind} onSelect={() => onPick(kind)}>
      <LineIcon kind={kind} className="text-foreground" />
      {lineLabel(kind)}
    </DropdownMenuItem>
  ))
}

const GRID_ROWS = 8
const GRID_COLS = 10

/** Rows and columns chosen by pointing at a grid, as in Docs and Slides. */
export function TableGrid({ onPick, asMenu = true }: { onPick: (rows: number, cols: number) => void; asMenu?: boolean }) {
  const [size, setSize] = useState({ rows: 1, cols: 1 })
  const cells = []
  for (let row = 1; row <= GRID_ROWS; row += 1) {
    for (let col = 1; col <= GRID_COLS; col += 1) {
      const on = row <= size.rows && col <= size.cols
      const props = {
        'data-table-cell': `${row}x${col}`,
        'aria-label': uit`${row} by ${col} table`,
        onPointerMove: () => setSize({ rows: row, cols: col }),
        onFocus: () => setSize({ rows: row, cols: col }),
        className: cn('size-5 rounded-[2px] border p-0 focus:bg-sky-500/30', on ? 'border-sky-500 bg-sky-500/20' : 'border-border bg-background'),
      }
      cells.push(asMenu
        ? <DropdownMenuItem key={`${row}x${col}`} {...props} onSelect={() => onPick(row, col)} />
        : <button key={`${row}x${col}`} type="button" {...props} onClick={() => onPick(row, col)} />)
    }
  }
  return (
    <div className="p-2" data-table-grid="">
      <div className="grid gap-0.5" style={{ gridTemplateColumns: `repeat(${GRID_COLS}, 1.25rem)` }}>{cells}</div>
      <div className="pt-2 text-center text-xs text-muted-foreground tabular-nums">{`${size.rows} × ${size.cols}`}</div>
    </div>
  )
}

import type { CSSProperties } from 'react'
import { ui } from '@/i18n/ui'
import { cn } from '@/lib/utils'
import { EMU_PER_PX, HANDLES, type Box, type Guide, type Handle, type Point } from '../model/geometry'

export interface OverlayItem {
  id: string
  box: Box
  /** Lines get end handles instead of a box. */
  ends?: [Point, Point]
}

export interface PeerOutline {
  clientId: number
  name: string
  color: string
  boxes: Box[]
}

const HANDLE_CURSORS: Record<Handle, number> = { n: 0, ne: 45, e: 90, se: 135, s: 180, sw: 225, w: 270, nw: 315 }
const CURSORS = ['ns-resize', 'nesw-resize', 'ew-resize', 'nwse-resize']

/** The resize cursor for a handle on a box turned by `rot` degrees. */
function cursorFor(handle: Handle, rot: number): string {
  const angle = (HANDLE_CURSORS[handle] + rot + 360 + 22.5) % 180
  return CURSORS[Math.floor(angle / 45) % 4]!
}

function handlePosition(handle: Handle, w: number, h: number): Point {
  const x = handle.includes('w') ? 0 : handle.includes('e') ? w : w / 2
  const y = handle.startsWith('n') ? 0 : handle.startsWith('s') ? h : h / 2
  return { x, y }
}

/**
 * The editing chrome drawn over the slide in screen pixels (so handles keep their size at every
 * zoom): selection outlines and handles, the rotate handle, line end handles, smart guides, the
 * marquee, a ghost of what is being drawn, and collaborators' selections with their names.
 */
export function SelectionOverlay({ scale, items, single, editing, guides, marquee, ghost, peers, showHandles }: {
  scale: number
  items: readonly OverlayItem[]
  /** Box handles for a lone element, or the bounds of several. */
  single: OverlayItem | null
  editing: boolean
  guides: readonly Guide[]
  marquee: Box | null
  ghost: { box?: Box; line?: [Point, Point] } | null
  peers: readonly PeerOutline[]
  showHandles: boolean
}) {
  const k = scale / EMU_PER_PX
  const rect = (box: Box): CSSProperties => ({
    position: 'absolute',
    left: box.x * k,
    top: box.y * k,
    width: Math.max(1, box.w * k),
    height: Math.max(1, box.h * k),
    transform: box.rot ? `rotate(${box.rot}deg)` : undefined,
  })
  return (
    <div className="pointer-events-none absolute inset-0 overflow-visible" data-selection-overlay="">
      {peers.map((peer) => peer.boxes.map((box, index) => (
        <div key={`${peer.clientId}:${index}`} style={{ ...rect(box), outline: `2px solid ${peer.color}`, outlineOffset: 2 }} data-peer-outline={peer.name}>
          {index === 0 && (
            <span className="absolute -top-5 left-0 rounded-sm px-1 text-[11px] leading-4 font-medium whitespace-nowrap text-white shadow-sm" style={{ backgroundColor: peer.color }}>
              {peer.name}
            </span>
          )}
        </div>
      )))}
      {items.map((item) => item.ends ? (
        <svg key={item.id} className="absolute overflow-visible" style={{ left: 0, top: 0, width: 1, height: 1 }} aria-hidden>
          <line x1={item.ends[0].x * k} y1={item.ends[0].y * k} x2={item.ends[1].x * k} y2={item.ends[1].y * k} className="stroke-sky-500" strokeWidth={1} strokeDasharray={editing ? '4 3' : undefined} />
        </svg>
      ) : (
        <div
          key={item.id}
          data-selected-element={item.id}
          style={rect(item.box)}
          className={cn('border border-sky-500', editing && 'border-dashed')}
        />
      ))}
      {single && !single.ends && (
        <div style={rect(single.box)} className={cn(items.length > 1 && 'border border-dashed border-sky-500/70')}>
          {showHandles && (
            <>
              {single.box.rot !== undefined && items.length === 1 && (
                <>
                  <span className="absolute left-1/2 h-4 w-px -translate-x-1/2 bg-sky-500" style={{ top: -18 }} />
                  <span
                    data-handle="rotate"
                    role="presentation"
                    title={ui("Rotate")}
                    className="pointer-events-auto absolute left-1/2 size-3 -translate-x-1/2 cursor-grab rounded-full border border-sky-600 bg-white shadow-sm dark:bg-zinc-100"
                    style={{ top: -24 }}
                  />
                </>
              )}
              {HANDLES.map((handle) => {
                const position = handlePosition(handle, single.box.w * k, single.box.h * k)
                return (
                  <span
                    key={handle}
                    data-handle={handle}
                    role="presentation"
                    className="pointer-events-auto absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-[2px] border border-sky-600 bg-white shadow-sm dark:bg-zinc-100"
                    style={{ left: position.x, top: position.y, cursor: cursorFor(handle, single.box.rot) }}
                  />
                )
              })}
            </>
          )}
        </div>
      )}
      {single?.ends && showHandles && single.ends.map((end, index) => (
        <span
          key={index}
          data-handle={index === 0 ? 'start' : 'end'}
          role="presentation"
          className="pointer-events-auto absolute size-3 -translate-x-1/2 -translate-y-1/2 cursor-crosshair rounded-full border border-sky-600 bg-white shadow-sm dark:bg-zinc-100"
          style={{ left: end.x * k, top: end.y * k }}
        />
      ))}
      {guides.map((guide, index) => (
        <div
          key={index}
          data-guide={guide.axis}
          className="absolute bg-rose-500"
          style={guide.axis === 'x'
            ? { left: guide.pos * k - 0.5, top: guide.from * k, width: 1, height: Math.max(1, (guide.to - guide.from) * k) }
            : { top: guide.pos * k - 0.5, left: guide.from * k, height: 1, width: Math.max(1, (guide.to - guide.from) * k) }}
        />
      ))}
      {marquee && <div data-marquee="" className="absolute border border-sky-500 bg-sky-500/10" style={rect(marquee)} />}
      {ghost?.box && <div className="absolute border border-dashed border-sky-500 bg-sky-500/5" style={rect(ghost.box)} />}
      {ghost?.line && (
        <svg className="absolute overflow-visible" style={{ left: 0, top: 0, width: 1, height: 1 }} aria-hidden>
          <line x1={ghost.line[0].x * k} y1={ghost.line[0].y * k} x2={ghost.line[1].x * k} y2={ghost.line[1].y * k} className="stroke-sky-500" strokeWidth={2} />
        </svg>
      )}
    </div>
  )
}

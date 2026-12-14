/**
 * Collaborators' selections over the grid: each session publishes its selection in awareness
 * (`sheetSelection`), and every other session on the same sheet is drawn as a colored outline
 * with the person's name, like Google Sheets.
 */
import { useEffect, useState, type RefObject } from 'react'
import type { Awareness } from 'y-protocols/awareness'
import type { SheetController } from './controller'
import { rangeBox, type Box, type SheetSelectionPresence } from './presence'

export function PresenceLayer({ controller, awareness, container }: {
  controller: SheetController
  awareness: Awareness
  container: RefObject<HTMLElement | null>
}) {
  const [boxes, setBoxes] = useState<Box[]>([])
  useEffect(() => {
    let frame = 0
    const draw = () => {
      frame = 0
      const element = container.current
      const sheetId = controller.activeSheetId()
      if (!element || !sheetId) return setBoxes([])
      const next: Box[] = []
      awareness.getStates().forEach((state, clientId) => {
        if (clientId === awareness.clientID) return
        const selection = (state as { sheetSelection?: SheetSelectionPresence }).sheetSelection
        const user = (state as { user?: { name?: string; color?: string } }).user
        if (!selection || selection.sheetId !== sheetId || !user?.name) return
        let box: ReturnType<typeof rangeBox> = null
        try {
          box = rangeBox(controller, element, selection.range)
        } catch {
          // The grid is not rendered yet.
        }
        if (box) next.push({ clientId, name: user.name, color: user.color ?? '#4472C4', ...box })
      })
      setBoxes((previous) => (JSON.stringify(previous) === JSON.stringify(next) ? previous : next))
    }
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(draw)
    }
    awareness.on('change', schedule)
    const events = [controller.api.Event.Scroll, controller.api.Event.SelectionChanged, controller.api.Event.ActiveSheetChanged, controller.api.Event.SheetZoomChanged]
    const disposers = events.map((event) => controller.api.addEvent(event as never, schedule as never))
    const command = controller.onCommand(schedule)
    const resize = new ResizeObserver(schedule)
    if (container.current) resize.observe(container.current)
    schedule()
    return () => {
      if (frame) cancelAnimationFrame(frame)
      awareness.off('change', schedule)
      for (const disposer of disposers) disposer.dispose()
      command.dispose()
      resize.disconnect()
    }
  }, [awareness, container, controller])

  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 z-[5] overflow-hidden">
      {boxes.map((box) => (
        <div key={box.clientId} data-presence-peer={box.name} className="absolute" style={{ left: box.left, top: box.top, width: box.width, height: box.height, border: `2px solid ${box.color}` }}>
          <span className="absolute -top-4 left-[-2px] whitespace-nowrap rounded-t-sm px-1 text-[10px] font-medium leading-4 text-white" style={{ background: box.color }}>
            {box.name}
          </span>
        </div>
      ))}
    </div>
  )
}

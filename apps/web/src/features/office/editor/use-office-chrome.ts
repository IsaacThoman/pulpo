import { useRef, useState, type RefObject } from 'react'
import type { FileViewContext } from '@/features/files/file-view'
import type { OfficeMenu } from '@/features/office/chrome/menu-model'
import type { OfficeEditMode } from '@/features/office/chrome/modes'
import { useBaseOfficeMenus } from './use-base-menus'
import { useOfficeEditMode, type OfficeDocumentState } from './use-office-document'

/** State the editor frame and an editor share: the mode, the notice row, the title field, and the base menus. */
export interface OfficeEditorChrome {
  mode: OfficeEditMode
  setMode: (mode: OfficeEditMode) => void
  /** The modes the header offers; empty hides the switch. */
  modes: readonly OfficeEditMode[]
  /** A failed action's message, shown under the header until dismissed. */
  notice: string | null
  setNotice: (notice: string | null) => void
  titleRef: RefObject<HTMLInputElement | null>
  /** File and View, for `mergeOfficeMenus` with the editor's own menus. */
  baseMenus: OfficeMenu[]
  pdfFallback?: () => void
  sheet?: string
}

/**
 * The chrome state of an Office editor. `modes` lists the modes the editor supports (Suggesting
 * only where it records suggestions); `pdfFallback` prints to PDF where the server can't convert;
 * `sheet` is the sheet a CSV download holds.
 */
export function useOfficeEditorChrome(document: OfficeDocumentState, view: FileViewContext, options: {
  modes?: readonly OfficeEditMode[]
  initialMode?: OfficeEditMode
  pdfFallback?: () => void
  sheet?: string
} = {}): OfficeEditorChrome {
  const titleRef = useRef<HTMLInputElement>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [mode, setMode] = useOfficeEditMode(document.editable, options.initialMode)
  const modes = options.modes ?? []
  const baseMenus = useBaseOfficeMenus(document, view, {
    titleRef,
    onError: setNotice,
    mode,
    modes,
    onModeChange: setMode,
    pdfFallback: options.pdfFallback,
    sheet: options.sheet,
  })
  return { mode, setMode, modes, notice, setNotice, titleRef, baseMenus, pdfFallback: options.pdfFallback, sheet: options.sheet }
}

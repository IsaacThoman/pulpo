import type { RefObject } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { DocKind } from '@pulpo/contracts'
import { FileClock, FilePlus2, FolderOpen, Pencil } from 'lucide-react'
import { ui, uit } from '@/i18n/ui'
import { downloadOriginalVersion, fetchOriginalVersion, fileOriginalQueryKey, filesQueryKey, restoreOriginalVersion } from '@/features/files/api'
import { useFileToasts } from '@/features/files/browser/toasts'
import { filesErrorMessage } from '@/features/files/file-display'
import type { FileViewContext } from '@/features/files/file-view'
import { DOC_KIND_GLYPHS } from '@/features/files/kind-glyphs'
import { createNewDoc, newDocLabel } from '@/features/files/new-docs'
import { revealFileInPlace } from '@/features/files/reveal'
import { useMainNavigate } from '@/features/side-panel/use-panel-actions'
import { useSidePanel } from '@/features/side-panel/store'
import { useAuth } from '@/stores/auth'
import { useOfficeDownload } from '@/features/office/chrome/downloads'
import type { OfficeMenu } from '@/features/office/chrome/menu-model'
import { OFFICE_EDIT_MODE_ICONS, officeEditModeLabel, type OfficeEditMode } from '@/features/office/chrome/modes'
import { useNewDocKinds } from '@/features/office/kinds'
import type { OfficeDocumentState } from './use-office-document'

/**
 * The menus every Office editor starts from: File (New, Rename, Download, the upload it was
 * imported from while it is kept, Show in folder) and View (the modes). Editors add their own
 * items and menus with `mergeOfficeMenus`.
 */
export function useBaseOfficeMenus(document: OfficeDocumentState, view: FileViewContext, options: {
  titleRef: RefObject<HTMLInputElement | null>
  onError: (message: string) => void
  mode?: OfficeEditMode
  modes?: readonly OfficeEditMode[]
  onModeChange?: (mode: OfficeEditMode) => void
  pdfFallback?: () => void
  sheet?: string
}): OfficeMenu[] {
  const { node, kind } = document
  const userId = useAuth((state) => state.user?.id)
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const goMain = useMainNavigate()
  const kinds = useNewDocKinds()
  const downloads = useOfficeDownload(node, kind, { onError: options.onError, pdfFallback: options.pdfFallback, sheet: options.sheet })
  // A document made with Edit keeps the upload it came from for a while (spec: 30 days).
  const original = useQuery({
    queryKey: fileOriginalQueryKey(userId, document.docId),
    queryFn: () => fetchOriginalVersion(document.docId),
    enabled: Boolean(node),
    staleTime: 60_000,
  }).data ?? null

  const downloadOriginal = async () => {
    if (!original) return
    try {
      await downloadOriginalVersion(document.docId, original)
    } catch (cause) {
      options.onError(filesErrorMessage(cause, original.name))
    }
  }

  const restoreOriginal = async () => {
    try {
      const restored = await restoreOriginalVersion(document.docId)
      await queryClient.invalidateQueries({ queryKey: filesQueryKey(userId) })
      useFileToasts.getState().show({
        message: uit`Restored “${restored.name}” next to this document`,
        action: { label: ui("Show in folder"), run: () => revealFileInPlace(restored, view.layout === 'panel', goMain) },
      })
    } catch (cause) {
      options.onError(filesErrorMessage(cause, original?.name))
    }
  }

  /** A new document beside this one, opened where this one is (the page or the panel). */
  const create = async (next: DocKind) => {
    try {
      const created = await createNewDoc(node?.parentId ?? null, next)
      await queryClient.invalidateQueries({ queryKey: filesQueryKey(userId) })
      if (view.layout === 'panel') useSidePanel.getState().navigate({ kind: 'file', id: created.id })
      else navigate(`/files/d/${created.id}`)
    } catch (cause) {
      options.onError(filesErrorMessage(cause))
    }
  }

  const file: OfficeMenu = {
    id: 'file',
    label: ui("File"),
    items: [
      {
        type: 'submenu',
        id: 'new',
        label: ui("New"),
        icon: FilePlus2,
        items: kinds.map((candidate) => ({
          id: `new-${candidate}`,
          label: newDocLabel(candidate, kinds.length === 1),
          icon: candidate === 'markdown' ? FilePlus2 : DOC_KIND_GLYPHS[candidate].icon,
          keywords: [ui("New")],
          onSelect: () => void create(candidate),
        })),
      },
      {
        id: 'rename',
        label: ui("Rename"),
        icon: Pencil,
        disabled: !node || Boolean(node.trashedAt),
        onSelect: () => {
          // After the menu has closed, so its focus return doesn't take the field's focus.
          window.setTimeout(() => {
            options.titleRef.current?.focus()
            options.titleRef.current?.select()
          })
        },
      },
      { type: 'separator' },
      {
        type: 'submenu',
        id: 'download',
        label: ui("Download"),
        disabled: !node,
        items: downloads.choices.map((choice) => ({
          id: `download-${choice.format}`,
          label: `${choice.label} (${choice.extension})`,
          keywords: [ui("Download"), ui("Export")],
          disabled: !downloads.available(choice) || downloads.busy !== null,
          onSelect: () => void downloads.download(choice),
        })),
      },
      ...original ? [
        {
          type: 'submenu' as const,
          id: 'original',
          label: ui("Original file"),
          icon: FileClock,
          items: [
            {
              id: 'download-original',
              label: uit`Download “${original.name}”`,
              keywords: [ui("Download"), ui("Original file")],
              onSelect: () => void downloadOriginal(),
            },
            {
              id: 'restore-original',
              label: ui("Restore as a copy"),
              keywords: [ui("Restore"), ui("Original file")],
              disabled: Boolean(node?.trashedAt),
              onSelect: () => void restoreOriginal(),
            },
          ],
        },
      ] : [],
      {
        id: 'show-in-folder',
        label: ui("Show in folder"),
        icon: FolderOpen,
        disabled: !node,
        onSelect: () => { if (node) revealFileInPlace(node, view.layout === 'panel', goMain) },
      },
    ],
  }
  const menus: OfficeMenu[] = [file]
  if (options.mode && options.onModeChange && options.modes?.length) {
    const onModeChange = options.onModeChange
    menus.push({
      id: 'view',
      label: ui("View"),
      items: [{
        type: 'submenu',
        id: 'mode',
        label: ui("Mode"),
        disabled: !document.editable,
        items: options.modes.map((mode) => ({
          id: `mode-${mode}`,
          label: officeEditModeLabel(mode),
          icon: OFFICE_EDIT_MODE_ICONS[mode],
          checked: options.mode === mode,
          onSelect: () => onModeChange(mode),
        })),
      }],
    })
  }
  return menus
}

import { Eye, MessageSquareDiff, Pencil, type LucideIcon } from 'lucide-react'
import { ui } from '@/i18n/ui'

/** How a person works on a live document, as in Google Docs: editing it, suggesting changes, or only reading. */
export const OFFICE_EDIT_MODES = ['editing', 'suggesting', 'viewing'] as const
export type OfficeEditMode = typeof OFFICE_EDIT_MODES[number]

export const OFFICE_EDIT_MODE_ICONS: Readonly<Record<OfficeEditMode, LucideIcon>> = {
  editing: Pencil,
  suggesting: MessageSquareDiff,
  viewing: Eye,
}

export function officeEditModeLabel(mode: OfficeEditMode): string {
  switch (mode) {
    case 'editing': return ui("Editing")
    case 'suggesting': return ui("Suggesting")
    case 'viewing': return ui("Viewing")
  }
}

export function officeEditModeDescription(mode: OfficeEditMode): string {
  switch (mode) {
    case 'editing': return ui("Edit the document directly")
    case 'suggesting': return ui("Edits become suggestions to accept or reject")
    case 'viewing': return ui("Read or print without changing anything")
  }
}

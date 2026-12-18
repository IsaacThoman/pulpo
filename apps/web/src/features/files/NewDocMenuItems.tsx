import type { DocKind } from '@pulpo/contracts'
import { FilePlus2 } from 'lucide-react'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import { useNewDocKinds } from '@/features/office/kinds'
import { DOC_KIND_GLYPHS } from './kind-glyphs'
import { newDocLabel } from './new-docs'

/**
 * The New menu's document items: Document, Spreadsheet, and Presentation when the server hosts
 * them, then the Markdown note (or just "New file" when it is the only kind). Shared by the Files
 * page, the sidebar's menus, and the Files button's menu.
 */
export function NewDocMenuItems({ onCreate }: { onCreate: (kind: DocKind) => void }) {
  const kinds = useNewDocKinds()
  const onlyMarkdown = kinds.length === 1
  return kinds.map((kind) => {
    const glyph = DOC_KIND_GLYPHS[kind]
    const Icon = kind === 'markdown' ? FilePlus2 : glyph.icon
    return (
      <DropdownMenuItem key={kind} data-doc-kind={kind} onSelect={() => onCreate(kind)}>
        <Icon className={cn(kind !== 'markdown' && [glyph.text, glyph.fill])} /> {newDocLabel(kind, onlyMarkdown)}
      </DropdownMenuItem>
    )
  })
}

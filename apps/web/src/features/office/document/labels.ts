import type { DocumentStyle } from '@pulpo/office/document'
import { ui } from '@/i18n/ui'

/** A style's name for menus: built-in styles in the app's language, others as the document names them. */
export function styleLabel(style: Pick<DocumentStyle, 'id' | 'name' | 'builtin'>): string {
  if (!style.builtin) return style.name
  switch (style.id) {
    case 'Normal': return ui("Normal text")
    case 'Title': return ui("Title")
    case 'Subtitle': return ui("Subtitle")
    case 'Heading1': return ui("Heading 1")
    case 'Heading2': return ui("Heading 2")
    case 'Heading3': return ui("Heading 3")
    case 'Heading4': return ui("Heading 4")
    case 'Heading5': return ui("Heading 5")
    case 'Heading6': return ui("Heading 6")
    case 'Quote': return ui("Quote")
    case 'ListParagraph': return ui("List paragraph")
    case 'Caption': return ui("Caption")
    case 'Header': return ui("Header")
    case 'Footer': return ui("Footer")
    case 'FootnoteText': return ui("Footnote text")
    case 'EndnoteText': return ui("Endnote text")
    default: return style.name
  }
}

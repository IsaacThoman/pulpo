import type { DocumentController } from '../use-document-controller'
import { DetailsDialog, PreferencesDialog, ShortcutsDialog, WordCountDialog } from './InfoDialogs'
import { DateDialog, EquationDialog, ImageOptionsDialog, LinkDialog, SpecialCharactersDialog, TableDialog, TableOfContentsDialog } from './InsertDialogs'
import { ColumnsDialog, PageSetupDialog, ParagraphDialog } from './LayoutDialogs'

/** The open dialog, if any. */
export function DocumentDialogs({ controller }: { controller: DocumentController }) {
  const { dialog } = controller
  if (!dialog || (!controller.canEdit && !['word-count', 'details', 'shortcuts', 'preferences'].includes(dialog.kind))) return null
  switch (dialog.kind) {
    case 'page-setup': return <PageSetupDialog controller={controller} />
    case 'word-count': return <WordCountDialog controller={controller} />
    case 'details': return <DetailsDialog controller={controller} />
    case 'shortcuts': return <ShortcutsDialog controller={controller} />
    case 'link': return <LinkDialog controller={controller} />
    case 'image-options': return <ImageOptionsDialog controller={controller} tab={dialog.tab ?? 'size'} />
    case 'special-characters': return <SpecialCharactersDialog controller={controller} />
    case 'equation': return <EquationDialog controller={controller} pos={dialog.pos} display={dialog.display} />
    case 'paragraph': return <ParagraphDialog controller={controller} />
    case 'table-insert':
    case 'table-properties': return <TableDialog controller={controller} />
    case 'preferences': return <PreferencesDialog controller={controller} />
    case 'columns': return <ColumnsDialog controller={controller} />
    case 'table-of-contents': return <TableOfContentsDialog controller={controller} />
    case 'date': return <DateDialog controller={controller} />
  }
}

import * as Print from 'expo-print'
import { PRINT_MARGIN_PT, printableMarkdownHtml } from '../features/chat/printHtml'

/** iOS rejects with this when the person closes the print sheet without printing. */
const PRINT_CANCELLED_CODE = 'ERR_PRINT_INCOMPLETE'

/**
 * Opens the system print dialog for `markdown`, laid out for paper. Resolves when the
 * print sheet is dismissed without printing, since that's the person's choice, not a failure.
 */
export async function printMarkdown(markdown: string): Promise<void> {
  try {
    await Print.printAsync({
      html: printableMarkdownHtml(markdown),
      // iOS lays the page out edge to edge and ignores CSS `@page` margins; Android uses the CSS.
      margins: { top: PRINT_MARGIN_PT, right: PRINT_MARGIN_PT, bottom: PRINT_MARGIN_PT, left: PRINT_MARGIN_PT },
    })
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === PRINT_CANCELLED_CODE) return
    throw error
  }
}

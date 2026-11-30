import * as Print from 'expo-print'
import { printableMarkdownHtml } from '../features/chat/printHtml'

/** Opens the system print dialog for `markdown`, laid out for paper. */
export async function printMarkdown(markdown: string): Promise<void> {
  await Print.printAsync({ html: printableMarkdownHtml(markdown) })
}

import * as Print from 'expo-print'
import { printableMarkdownHtml, type PrintDocument } from '../features/chat/printHtml'

/** Opens the system print dialog for `document`'s Markdown, laid out for paper. */
export async function printMarkdown(document: PrintDocument): Promise<void> {
  await Print.printAsync({ html: printableMarkdownHtml(document) })
}

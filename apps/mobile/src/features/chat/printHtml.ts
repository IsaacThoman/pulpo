import katex from 'katex'
import { Marked, type RendererObject, type TokenizerAndRendererExtension, type Tokens } from 'marked'
import { linkMarkdownImages, normalizeMathDelimiters, unwrapBoxedMinipages } from '@pulpo/client-core'

export interface PrintDocument {
  /** The Markdown to print. */
  markdown: string
  /** Shown above the content and used as the document title, such as the chat's title. */
  title?: string
  /** A quieter line under the title, such as who wrote the message and when. */
  subtitle?: string
}

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!)
}

function renderMath(tex: string, displayMode: boolean): string {
  // MathML needs no fonts or stylesheet, so it prints from an offline page in WebKit and Chromium alike.
  return katex.renderToString(tex, { displayMode, output: 'mathml', throwOnError: false, strict: 'ignore' })
}

interface MathToken extends Tokens.Generic {
  text: string
}

const blockMath: TokenizerAndRendererExtension = {
  name: 'blockMath',
  level: 'block',
  start: (source) => source.match(/^\$\$/m)?.index,
  tokenizer(source) {
    const match = /^\$\$(?:[ \t]*\n)?([\s\S]+?)(?:\n[ \t]*)?\$\$[ \t]*(?:\n+|$)/.exec(source)
    if (!match) return undefined
    return { type: 'blockMath', raw: match[0], text: match[1]!.trim() }
  },
  renderer: (token) => `<div class="math">${renderMath((token as MathToken).text, true)}</div>\n`,
}

const inlineMath: TokenizerAndRendererExtension = {
  name: 'inlineMath',
  level: 'inline',
  start: (source) => {
    const index = source.indexOf('$')
    return index === -1 ? undefined : index
  },
  tokenizer(source) {
    // `normalizeMathDelimiters` has already escaped every literal dollar, so a bare pair is math.
    const display = /^\$\$([^\n]+?)\$\$/.exec(source)
    if (display) return { type: 'inlineMath', raw: display[0], text: display[1]!.trim(), displayMode: true }
    const match = /^\$(?!\$)((?:\\.|[^\\\n$])+?)\$/.exec(source)
    if (!match) return undefined
    return { type: 'inlineMath', raw: match[0], text: match[1]!, displayMode: false }
  },
  renderer: (token) => renderMath((token as MathToken).text, token.displayMode === true),
}

/** Only links a reader could follow are kept; anything else prints as its text. */
function safeHref(href: string): string | null {
  try {
    const url = new URL(href)
    return ['http:', 'https:', 'mailto:'].includes(url.protocol) ? url.href : null
  } catch {
    return null
  }
}

const renderer: RendererObject = {
  // Model output is untrusted: raw HTML prints as the text it is instead of running in the print view.
  html: ({ text }) => escapeHtml(text),
  link({ href, tokens }) {
    const label = this.parser.parseInline(tokens)
    const target = safeHref(href)
    if (!target) return label
    // Paper can't be tapped, so a link whose text hides its address prints the address after it.
    const plainLabel = tokens.map((token) => token.raw).join('')
    const shown = target.replace(/^mailto:/, '')
    const address = plainLabel === href || plainLabel === shown ? '' : ` <span class="href">(${escapeHtml(shown)})</span>`
    return `<a href="${escapeHtml(target)}">${label}</a>${address}`
  },
  // `linkMarkdownImages` turns images into links first; anything left prints as its description.
  image: ({ text }) => escapeHtml(text),
}

const markdownParser = new Marked({ gfm: true, breaks: false, async: false })
markdownParser.use({ extensions: [blockMath, inlineMath], renderer })

const PRINT_STYLES = `
@page { margin: 18mm 16mm; }
:root { color-scheme: light; }
* { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; }
body { margin: 0; padding: 0 1pt; color: #111; background: #fff; font: 11pt/1.5 -apple-system, "Helvetica Neue", Roboto, Arial, sans-serif; overflow-wrap: break-word; }
header { margin-bottom: 14pt; padding-bottom: 8pt; border-bottom: 1px solid #d0d0d0; }
header .title { margin: 0; font-size: 15pt; font-weight: 600; line-height: 1.3; }
header .subtitle { margin: 3pt 0 0; color: #666; font-size: 9pt; }
h1, h2, h3, h4, h5, h6 { margin: 1.2em 0 0.45em; line-height: 1.25; font-weight: 600; break-after: avoid; page-break-after: avoid; }
h1 { font-size: 18pt; } h2 { font-size: 15pt; } h3 { font-size: 13pt; } h4, h5, h6 { font-size: 11pt; } h6 { color: #555; }
main > :first-child { margin-top: 0; }
p, ul, ol, pre, table, blockquote, .math { margin: 0 0 0.75em; }
ul, ol { padding-left: 1.5em; }
li { margin: 0.15em 0; }
li > p { margin: 0 0 0.35em; }
li > input[type="checkbox"] { margin: 0 0.4em 0 -1.3em; vertical-align: middle; }
li:has(> input[type="checkbox"]) { list-style: none; }
a { color: inherit; text-decoration: underline; }
.href { color: #555; font-size: 0.85em; word-break: break-all; }
code, pre { font-family: ui-monospace, Menlo, "Roboto Mono", monospace; font-size: 9.5pt; }
:not(pre) > code { padding: 0.05em 0.3em; border-radius: 3px; background: #f1f1f1; }
pre { padding: 8pt 10pt; border: 1px solid #ddd; border-radius: 4px; background: #f7f7f7; white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.4; }
blockquote { padding: 0 0 0 10pt; border-left: 3px solid #ccc; color: #444; }
hr { margin: 1.2em 0; border: 0; border-top: 1px solid #ccc; }
table { width: 100%; border-collapse: collapse; font-size: 10pt; }
th, td { padding: 4pt 6pt; border: 1px solid #ccc; text-align: left; vertical-align: top; }
th { background: #f1f1f1; font-weight: 600; }
thead { display: table-header-group; }
tr, pre, blockquote, .math { break-inside: avoid; page-break-inside: avoid; }
.math { text-align: center; overflow-wrap: normal; }
math { font-size: 1.1em; }
`

/** A self-contained, light-themed HTML page that prints `markdown` the way it reads in the chat. */
export function printableMarkdownHtml({ markdown, title, subtitle }: PrintDocument): string {
  const source = normalizeMathDelimiters(linkMarkdownImages(unwrapBoxedMinipages(markdown)), { displayMathStyle: 'multiline' })
  const body = markdownParser.parse(source) as string
  const heading = title || subtitle
    ? `<header>${title ? `<h1 class="title">${escapeHtml(title)}</h1>` : ''}${subtitle ? `<p class="subtitle">${escapeHtml(subtitle)}</p>` : ''}</header>`
    : ''
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>${escapeHtml(title || 'Pulpo')}</title>
<style>${PRINT_STYLES}</style>
</head>
<body>
${heading}<main>
${body}</main>
</body>
</html>
`
}

import { Lexer, type Token, type Tokens } from 'marked'

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'', nbsp: ' ' }

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, name: string) => {
    if (name[0] === '#') {
      const codePoint = name[1] === 'x' || name[1] === 'X' ? Number.parseInt(name.slice(2), 16) : Number.parseInt(name.slice(1), 10)
      return Number.isFinite(codePoint) && codePoint > 0 && codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : entity
    }
    return ENTITIES[name.toLowerCase()] ?? entity
  })
}

/** A link as plain text: its label with the address after it, or just the address when that is the label. */
function linkText(label: string, href: string): string {
  const address = href.replace(/^mailto:/i, '')
  if (!label || label === href || label === address) return address
  return `${label} (${address})`
}

function inline(tokens: Token[] | undefined): string {
  if (!tokens) return ''
  return tokens.map((token) => {
    switch (token.type) {
      case 'link': return linkText(inline((token as Tokens.Link).tokens), (token as Tokens.Link).href)
      case 'image': {
        const image = token as Tokens.Image
        return image.text ? `${decodeEntities(image.text)} (${image.href})` : image.href
      }
      case 'codespan': return (token as Tokens.Codespan).text
      case 'br': return '\n'
      case 'html': return /^<br\s*\/?>$/i.test(token.text.trim()) ? '\n' : ''
      case 'escape': return token.text
      case 'text': return 'tokens' in token && token.tokens ? inline(token.tokens) : decodeEntities(token.text)
      default: return 'tokens' in token && token.tokens ? inline(token.tokens) : 'text' in token ? decodeEntities(String(token.text)) : ''
    }
  }).join('')
}

function list(token: Tokens.List, depth: number): string {
  const indent = '  '.repeat(depth)
  const start = typeof token.start === 'number' ? token.start : 1
  return token.items.map((item, index) => {
    const marker = item.task ? (item.checked ? '☑' : '☐') : token.ordered ? `${start + index}.` : '•'
    const [first, ...rest] = blocks(item.tokens, depth + 1).split('\n')
    const continuation = rest.map((line) => line && !line.startsWith(indent + '  ') ? `${indent}  ${line}` : line)
    return [`${indent}${marker} ${first ?? ''}`, ...continuation].join('\n')
  }).join('\n')
}

function block(token: Token, depth: number): string | null {
  switch (token.type) {
    case 'space':
    case 'hr':
      return null
    case 'heading':
    case 'paragraph':
      return inline((token as Tokens.Heading | Tokens.Paragraph).tokens)
    case 'text':
      return 'tokens' in token && token.tokens ? inline(token.tokens) : decodeEntities(token.text)
    case 'code':
      return (token as Tokens.Code).text
    case 'blockquote':
      return blocks((token as Tokens.Blockquote).tokens, 0).split('\n').map((line) => line ? `> ${line}` : '>').join('\n')
    case 'list':
      return list(token as Tokens.List, depth)
    case 'table': {
      const table = token as Tokens.Table
      return [table.header, ...table.rows].map((row) => row.map((cell) => inline(cell.tokens)).join(' | ')).join('\n')
    }
    case 'html':
      return decodeEntities(token.text.replace(/<[^>]*>/g, '')).trim() || null
    default:
      return 'tokens' in token && token.tokens ? inline(token.tokens) : 'text' in token ? decodeEntities(String(token.text)) : null
  }
}

function blocks(tokens: Token[], depth: number): string {
  const separator = depth > 0 ? '\n' : '\n\n'
  return tokens.map((token) => block(token, depth)).filter((text): text is string => text !== null && text !== '').join(separator)
}

/**
 * Markdown as plain text for sharing: no heading, emphasis, or code markers; links as "label (url)";
 * lists with bullets or numbers; tables as rows of cells separated by " | ".
 */
export function markdownToPlainText(markdown: string): string {
  if (!markdown.trim()) return ''
  return blocks(Lexer.lex(markdown.replace(/\r\n?/g, '\n')), 0).replace(/\n{3,}/g, '\n\n').trim()
}

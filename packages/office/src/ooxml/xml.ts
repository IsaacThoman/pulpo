/**
 * XML for Office parts. Office files never carry a DOCTYPE, so both parsers refuse one outright:
 * no entity expansion (billion laughs) and no external entities, whatever the parser supports.
 */
import { DOMParser, XMLSerializer, type Document, type Node } from '@xmldom/xmldom'
import { XMLParser, type X2jOptions } from 'fast-xml-parser'

export type XmlErrorCode = 'xml_invalid' | 'xml_doctype' | 'xml_too_large'

export class XmlError extends Error {
  readonly code: XmlErrorCode
  constructor(code: XmlErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'XmlError'
    this.code = code
  }
}

/** Characters in one XML part; larger parts are refused before parsing. */
export const MAX_XML_LENGTH = 256 * 1024 * 1024

/** The declaration Office writes at the top of every part. */
export const XML_DECLARATION = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n'

function checkInput(text: string): void {
  if (text.length > MAX_XML_LENGTH) throw new XmlError('xml_too_large', 'XML part is too large')
  if (/<!DOCTYPE/i.test(text)) throw new XmlError('xml_doctype', 'XML with a DOCTYPE is not accepted')
}

/** Parses a part into a DOM (namespace-aware), refusing malformed XML and DOCTYPEs. */
export function parseXmlDocument(text: string): Document {
  checkInput(text)
  const parser = new DOMParser({
    onError: (level, message) => {
      if (level !== 'warning') throw new XmlError('xml_invalid', `Invalid XML: ${message}`)
    },
  })
  try {
    const document = parser.parseFromString(text, 'application/xml')
    if (!document.documentElement) throw new XmlError('xml_invalid', 'Invalid XML: no root element')
    return document
  } catch (error) {
    if (error instanceof XmlError) throw error
    throw new XmlError('xml_invalid', `Invalid XML: ${error instanceof Error ? error.message : String(error)}`, { cause: error })
  }
}

export function serializeXml(node: Node): string {
  return new XMLSerializer().serializeToString(node)
}

/** Attribute keys carry this prefix in `parseXml` output (`{ '@_r:id': 'rId1' }`). */
export const XML_ATTRIBUTE_PREFIX = '@_'

const DEFAULT_PARSER_OPTIONS: Partial<X2jOptions> = {
  ignoreAttributes: false,
  attributeNamePrefix: XML_ATTRIBUTE_PREFIX,
  // Values stay strings: "007" and "1E3" in Office XML are not numbers to reinterpret.
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: false,
  processEntities: true,
  // Numeric character references (&#169;) are decoded only with this on.
  htmlEntities: true,
  ignoreDeclaration: true,
  ignorePiTags: true,
}

/**
 * Parses a part into plain objects with fast-xml-parser (attributes prefixed `@_`, text as
 * `#text`, all values strings). `options` override the defaults, e.g. `isArray` or
 * `preserveOrder`. Refuses DOCTYPEs; fast-xml-parser itself is lenient about malformed XML.
 */
export function parseXml(text: string, options: Partial<X2jOptions> = {}): Record<string, unknown> {
  checkInput(text)
  try {
    return new XMLParser({ ...DEFAULT_PARSER_OPTIONS, ...options }).parse(text) as Record<string, unknown>
  } catch (error) {
    throw new XmlError('xml_invalid', `Invalid XML: ${error instanceof Error ? error.message : String(error)}`, { cause: error })
  }
}

function isXmlCharacter(code: number): boolean {
  return code === 0x9 || code === 0xa || code === 0xd || (code >= 0x20 && code <= 0xd7ff) || (code >= 0xe000 && code <= 0xfffd) || code >= 0x10000
}

/** Removes characters XML 1.0 cannot hold (most C0 controls, lone surrogates, U+FFFE/U+FFFF). */
export function stripInvalidXmlChars(text: string): string {
  let kept = ''
  let changed = false
  // Iterating a string yields whole code points; a lone surrogate comes through on its own.
  for (const character of text) {
    if (isXmlCharacter(character.codePointAt(0)!)) kept += character
    else changed = true
  }
  return changed ? kept : text
}

/** Escapes text content, dropping characters XML cannot hold. */
export function escapeXmlText(text: string): string {
  return stripInvalidXmlChars(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** Escapes an attribute value for double quotes, keeping tabs and line breaks as references. */
export function escapeXmlAttribute(text: string): string {
  return escapeXmlText(text).replace(/"/g, '&quot;').replace(/\t/g, '&#9;').replace(/\n/g, '&#10;').replace(/\r/g, '&#13;')
}

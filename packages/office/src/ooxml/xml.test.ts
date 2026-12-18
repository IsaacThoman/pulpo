import { describe, expect, it } from 'vitest'
import { escapeXmlAttribute, escapeXmlText, parseXml, parseXmlDocument, serializeXml, stripInvalidXmlChars, XmlError } from './xml.js'

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'

describe('parseXmlDocument', () => {
  it('parses namespaced parts', () => {
    const document = parseXmlDocument(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n<w:document xmlns:w="${W}"><w:body><w:p><w:r><w:t xml:space="preserve">Caf&#233; &amp; co </w:t></w:r></w:p></w:body></w:document>`)
    const text = document.getElementsByTagNameNS(W, 't')[0]!
    expect(text.textContent).toBe('Café & co ')
    expect(serializeXml(text)).toContain('Café &amp; co')
  })

  it('refuses malformed XML and DOCTYPEs', () => {
    expect(() => parseXmlDocument('<a><b></a>')).toThrow(XmlError)
    expect(() => parseXmlDocument('')).toThrow(XmlError)
    const laughs = '<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;">]><a>&lol2;</a>'
    expect(() => parseXmlDocument(laughs)).toThrow(expect.objectContaining({ code: 'xml_doctype' }))
    const external = '<!DOCTYPE a [<!ENTITY x SYSTEM "file:///etc/passwd">]><a>&x;</a>'
    expect(() => parseXmlDocument(external)).toThrow(expect.objectContaining({ code: 'xml_doctype' }))
  })
})

describe('parseXml', () => {
  it('keeps values as strings and decodes entities once', () => {
    const parsed = parseXml('<?xml version="1.0"?><c r="A1" s="007"><v>1E3</v><t>a &amp;lt; &#169;</t></c>')
    expect(parsed).toEqual({ c: { '@_r': 'A1', '@_s': '007', v: '1E3', t: 'a &lt; ©' } })
  })

  it('handles many entity references in large parts', () => {
    const parsed = parseXml(`<r>${'<t>a &amp; b</t>'.repeat(20_000)}</r>`, { isArray: (name) => name === 't' })
    expect((parsed.r as { t: string[] }).t).toHaveLength(20_000)
  })

  it('refuses DOCTYPEs', () => {
    expect(() => parseXml('<!DOCTYPE a [<!ENTITY b "c">]><a>&b;</a>')).toThrow(expect.objectContaining({ code: 'xml_doctype' }))
  })
})

describe('escaping', () => {
  it('escapes text and attributes and drops characters XML cannot hold', () => {
    expect(escapeXmlText('a < b & c > d')).toBe('a &lt; b &amp; c &gt; d')
    expect(escapeXmlAttribute('say "hi"\n\tnow')).toBe('say &quot;hi&quot;&#10;&#9;now')
    expect(stripInvalidXmlChars('a\u0000b\u0007c\td\ne￾f')).toBe('abc\td\nef')
    expect(stripInvalidXmlChars('😀\uD800x\uDC00')).toBe('😀x')
  })

  it('round-trips escaped text through the parser', () => {
    const value = 'Tom & "Jerry" <3 é'
    const document = parseXmlDocument(`<a b="${escapeXmlAttribute(value)}">${escapeXmlText(value)}</a>`)
    expect(document.documentElement!.getAttribute('b')).toBe(value)
    expect(document.documentElement!.textContent).toBe(value)
  })
})

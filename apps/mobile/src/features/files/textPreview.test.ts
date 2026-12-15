import { describe, expect, it } from 'vitest'
import { displayText, looksBinary, textChunks, textPreviewKind, wrapsLinesByDefault } from './textPreview'

describe('Android text previews', () => {
  it('shows code, text, CSV, JSON and Markdown in Pulpo', () => {
    expect(textPreviewKind('script.py', 'text/x-python', 120)).toBe('text')
    expect(textPreviewKind('data.csv', undefined, 120)).toBe('text')
    expect(textPreviewKind('data.json', 'application/json', 120)).toBe('text')
    expect(textPreviewKind('App.tsx', 'application/octet-stream', 120)).toBe('text')
    expect(textPreviewKind('README.md', undefined, 120)).toBe('markdown')
    expect(textPreviewKind('notes', 'text/plain', 120)).toBe('text')
  })

  it('shows HTML as its source', () => {
    expect(textPreviewKind('page.html', 'text/html', 120)).toBe('html')
    expect(textPreviewKind('export', 'text/html', 120)).toBe('html')
  })

  it('leaves media, documents, calendars, contact cards and very large text to other apps', () => {
    expect(textPreviewKind('photo.png', 'image/png', 120)).toBeNull()
    expect(textPreviewKind('report.pdf', 'application/pdf', 120)).toBeNull()
    expect(textPreviewKind('song.mp3', 'text/plain', 120)).toBeNull()
    expect(textPreviewKind('meeting.ics', 'text/calendar', 120)).toBeNull()
    expect(textPreviewKind('contact', 'text/vcard', 120)).toBeNull()
    expect(textPreviewKind('huge.log', 'text/plain', 3 * 1024 * 1024)).toBeNull()
  })

  it('wraps prose and keeps the lines of code, CSV and JSON', () => {
    expect(wrapsLinesByDefault('notes.txt', 'text/plain')).toBe(true)
    expect(wrapsLinesByDefault('server.log', undefined)).toBe(true)
    expect(wrapsLinesByDefault('notes', 'text/plain')).toBe(true)
    expect(wrapsLinesByDefault('data.csv', 'text/csv')).toBe(false)
    expect(wrapsLinesByDefault('data.json', 'application/json')).toBe(false)
    expect(wrapsLinesByDefault('App.tsx', 'application/octet-stream')).toBe(false)
    expect(wrapsLinesByDefault('export', 'text/csv')).toBe(false)
  })

  it('indents minified JSON and leaves other text as it is', () => {
    expect(displayText('data.json', undefined, '{"a":1,"b":[true]}')).toBe('{\n  "a": 1,\n  "b": [\n    true\n  ]\n}')
    expect(displayText('data.json', undefined, '{"a":\n1}')).toBe('{"a":\n1}')
    expect(displayText('broken.json', undefined, '{"a":')).toBe('{"a":')
    expect(displayText('notes.txt', 'text/plain', '{"a":1}')).toBe('{"a":1}')
  })

  it('spots binary files under text names', () => {
    expect(looksBinary('PK\u0003\u0004\u0000\u0000')).toBe(true)
    expect(looksBinary('plain text')).toBe(false)
  })

  it('splits text into runs of lines, normalising line endings', () => {
    expect(textChunks('a\r\nb\rc\nd\n', 2)).toEqual(['a\nb', 'c\nd'])
    expect(textChunks('', 2)).toEqual([''])
    expect(textChunks('one line', 2)).toEqual(['one line'])
  })
})

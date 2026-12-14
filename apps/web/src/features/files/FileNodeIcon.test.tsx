// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { FileNodeIcon } from './FileNodeIcon'

afterEach(cleanup)

const icon = (node: Parameters<typeof FileNodeIcon>[0]['node']) => render(<FileNodeIcon node={node} />).container.querySelector('svg')!.getAttribute('class') ?? ''

describe('FileNodeIcon', () => {
  it('fills live documents in their kind colour and outlines uploads of the same family', () => {
    const live = icon({ kind: 'doc', name: 'Plan.docx', mimeType: null, docKind: 'document' })
    const upload = icon({ kind: 'blob', name: 'Plan.docx', mimeType: 'application/octet-stream' })
    expect(live).toContain('text-blue-600')
    expect(live).toContain('fill-blue-500/20')
    expect(upload).toContain('text-blue-600')
    expect(upload).not.toContain('fill-')
  })

  it('colours each family and PDFs', () => {
    expect(icon({ kind: 'doc', name: 'Budget.xlsx', mimeType: null, docKind: 'spreadsheet' })).toContain('emerald')
    expect(icon({ kind: 'blob', name: 'Budget.ods', mimeType: null })).toContain('emerald')
    expect(icon({ kind: 'doc', name: 'Deck.pptx', mimeType: null, docKind: 'presentation' })).toContain('orange')
    expect(icon({ kind: 'blob', name: 'Deck.key', mimeType: null })).toContain('orange')
    expect(icon({ kind: 'blob', name: 'Paper.pdf', mimeType: 'application/pdf' })).toContain('red')
    expect(icon({ kind: 'doc', name: 'Notes.md', mimeType: null })).toContain('text-muted-foreground')
  })

  it("lets a chosen colour replace the kind's, filled only for live documents", () => {
    expect(icon({ kind: 'doc', name: 'Plan.docx', mimeType: null, docKind: 'document', color: 'red' })).toMatch(/fill-/)
    expect(icon({ kind: 'blob', name: 'Plan.docx', mimeType: null, color: 'red' })).not.toMatch(/fill-/)
  })
})

import { describe, expect, it } from 'vitest'
import { prepareShare, sharedChatSchema } from '@pulpo/contracts'
import { projectSharedMessages } from './shared'

const response = {
  id: 'first', modelId: 'model-id', model: { id: 'model-id', name: 'Test assistant', logo: 'pulpo' },
  createdAt: '2026-08-20T12:00:01.000Z', status: 'completed',
  input: [{ role: 'user', content: '**Question**' }],
  output: [
    { type: 'message', content: [{ type: 'output_text', text: '# Answer\n\n$E=mc^2$', annotations: ['private'] }] },
    { type: 'message', content: [{ type: 'output_text', text: '| A | B |\n| - | - |' }] },
  ],
}
const preview = sharedChatSchema.parse({
  chat: { id: 'chat', title: 'Title', modelId: 'Pulpo', createdAt: response.createdAt },
  responses: [response, { ...response, id: 'second', input: [{ role: 'user', content: 'Later' }] }],
})

describe('mobile shared chat', () => {
  it('publishes only the selected replies and renders their visible markdown in order', () => {
    const draft = prepareShare({ preview, revision: 'r' }, 'snapshot', 'first')!
    expect(draft.selection).toEqual({ mode: 'snapshot', throughResponseId: 'first', revision: 'r' })
    expect(projectSharedMessages(draft.transcript.responses)).toEqual([
      { id: 'first:input', role: 'user', text: '**Question**', modelId: 'Test assistant' },
      { id: 'first', role: 'assistant', text: '# Answer\n\n$E=mc^2$\n\n| A | B |\n| - | - |', modelId: 'Test assistant' },
    ])
    expect(JSON.stringify(draft.transcript)).not.toContain('private')
  })

  it('requires explicit live mode for future updates and never broadens a missing selection', () => {
    const state = { preview, revision: 'r' }
    expect(prepareShare(state, 'snapshot', 'missing')).toBeNull()
    expect(prepareShare(state, 'live', 'first')).toEqual({ transcript: preview, selection: { mode: 'live', revision: 'r' } })
    expect(sharedChatSchema.safeParse({ ...preview, responses: [{ ...response, output: [{ type: 'reasoning' }] }] }).success).toBe(false)
  })
})

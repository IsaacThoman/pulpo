import { randomUUID } from 'node:crypto'
import Fastify from 'fastify'
import { describe, expect, it, vi } from 'vitest'
import { registerShareRoutes } from './routes.js'

const select = vi.hoisted(() => vi.fn())
vi.mock('../database/client.js', () => ({ db: { select } }))
vi.mock('../jobs.js', () => ({}))
vi.mock('../auth/service.js', () => ({ requireUser: () => ({ id: 'owner' }) }))
vi.mock('../redis.js', () => ({ createRedis: () => ({ quit: async () => {} }) }))

describe('public share wire format', () => {
  it('allowlists visible fields for a pre-existing live link, including nested content parts', async () => {
    const fileId = randomUUID()
    const chat = { id: randomUUID(), title: 'Title', createdAt: new Date(), activeBranchLeafId: randomUUID() }
    const turn = {
      id: chat.activeBranchLeafId, parentResponseId: null, createdAt: new Date(), modelId: 'catalog-id',
      metadata: { importedModelId: 'secret-import' }, instructions: 'secret-instructions',
      input: [
        { role: 'developer', content: 'secret-developer' },
        { role: 'user', content: 'secret-context' },
        { role: 'user', content: [
          { type: 'input_text', text: `Question\n\n[Plan](/files/d/${fileId})`, annotations: ['secret-user-annotation'] },
          { type: 'input_file', name: 'secret-filename', text: 'secret-file', attachment_id: 'secret-attachment' },
          { type: 'input_image', image_url: 'secret-url' },
          { type: 'future', text: 'secret-user-future' },
        ] },
        { role: 'user', type: 'future', content: 'secret-future-user' },
      ],
      output: [
        null, { type: 'reasoning', summary: 'secret-thought' },
        { type: 'pulpo_recall', excerpts: ['secret-recall'] },
        { type: 'pulpo_tool', tool: 'read_chat', arguments: 'secret-arguments', output: 'secret-read-chat' },
        { type: 'pulpo_tool', tool: 'exec_command', output: 'secret-command' },
        { type: 'pulpo_compaction', context: 'secret-compaction' },
        { type: 'pulpo_attachment', name: 'secret-output-file' },
        { type: 'future', content: 'secret-future-item', role: 'assistant' },
        { type: 'message', role: 'developer', content: 'secret-output-role' },
        { type: 'message', role: 'assistant', content: [
          { type: 'output_text', text: `Answer [Report](/files/f/${fileId})`, annotations: [{ url: 'secret-annotation' }] },
          { type: 'future', text: 'secret-future-part' },
          { type: 'output_text', text: { raw: 'secret-object' } },
        ] },
        { type: 'message', role: 'assistant', content: [{ type: 'refusal', refusal: 'Visible refusal' }] },
      ],
    }
    select.mockReturnValueOnce({ from: () => ({ innerJoin: () => ({ where: () => ({ limit: () => [{ chat, snapshot: null }] }) }) }) })
      .mockReturnValueOnce({ from: () => ({ where: () => ({ orderBy: () => [turn] }) }) })
      .mockReturnValueOnce({ from: () => ({ leftJoin: () => ({ where: () => [{ id: turn.modelId, name: 'Test model' }] }) }) })
    const app = Fastify()
    await registerShareRoutes(app)
    try {
      const response = await app.inject('/api/shares/existing')
      expect(response.statusCode).toBe(200)
      expect(response.headers['cache-control']).toBe('no-store')
      for (const marker of JSON.stringify(turn).match(/secret-[a-z-]+/g)!) expect(response.body).not.toContain(marker)
      expect(response.body).not.toContain(fileId)
      expect(response.body).not.toContain('/files/')
      expect(response.json().responses).toEqual([expect.objectContaining({
        input: [{ role: 'user', content: 'Question\n\nPlan' }],
        model: { id: 'catalog-id', name: 'Test model', logo: 'pulpo' },
        output: [
          { type: 'message', content: [{ type: 'output_text', text: 'Answer Report' }] },
          { type: 'message', content: [{ type: 'output_text', text: 'Visible refusal' }] },
        ],
      })])
    } finally { await app.close() }
  })
})

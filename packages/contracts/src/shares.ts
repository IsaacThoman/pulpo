import { z } from 'zod'

/** The only fields stored in a public snapshot or returned to a link recipient. */
export const sharedChatSchema = z.object({
  chat: z.object({ id: z.string(), title: z.string(), modelId: z.string(), createdAt: z.string() }),
  responses: z.array(z.object({
    id: z.string(),
    createdAt: z.string(),
    status: z.enum(['completed', 'failed']),
    modelId: z.string(),
    model: z.object({ id: z.string(), name: z.string(), logo: z.string() }).nullable(),
    input: z.array(z.object({ role: z.literal('user'), content: z.string() })),
    output: z.array(z.object({
      type: z.literal('message'),
      content: z.array(z.object({ type: z.literal('output_text'), text: z.string() })),
    })),
  })),
})

export type SharedChat = z.infer<typeof sharedChatSchema>
export type ShareMode = 'snapshot' | 'live'
export interface SharePreview { preview: SharedChat; revision: string }
export interface ShareRecord {
  id: string
  mode: ShareMode
  createdAt: string
  revokedAt: string | null
  expiresAt: string | null
}

export interface ShareSelection {
  mode: ShareMode
  revision: string
  throughResponseId?: string
}

/** Bind the exact transcript shown in the preview to the request that publishes it. */
export function prepareShare({ preview, revision }: SharePreview, mode: ShareMode, throughResponseId?: string):
  { transcript: SharedChat; selection: ShareSelection } | null {
  if (mode === 'live') return { transcript: preview, selection: { mode, revision } }
  const index = throughResponseId === undefined ? preview.responses.length - 1
    : preview.responses.findIndex((response) => response.id === throughResponseId)
  if (index < 0) return null
  return {
    transcript: { chat: preview.chat, responses: preview.responses.slice(0, index + 1) },
    selection: { mode, revision, throughResponseId: preview.responses[index]!.id },
  }
}

export function activeShares(result: { data: { share: ShareRecord }[] }): ShareRecord[] {
  return result.data.map(({ share }) => share).filter((share) =>
    !share.revokedAt && (!share.expiresAt || Date.parse(share.expiresAt) > Date.now()))
}

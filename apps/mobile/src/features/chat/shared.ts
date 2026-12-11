import type { SharedChat } from '@pulpo/contracts'

export type SharedMessage = {
  id: string
  role: 'user' | 'assistant'
  text: string
  modelId: string
}

export function projectSharedMessages(responses: SharedChat['responses']): SharedMessage[] {
  return responses.flatMap<SharedMessage>((response) => {
    const modelId = response.model?.name ?? response.modelId
    const prompt = response.input[0]?.content
    const text = response.output.map((item) => item.content.map((part) => part.text).join('')).join('\n\n')
    return [
      ...(prompt ? [{ id: `${response.id}:input`, role: 'user' as const, text: prompt, modelId }] : []),
      { id: response.id, role: 'assistant', text: text || (response.status === 'failed' ? 'This response failed.' : 'No text output.'), modelId },
    ]
  })
}

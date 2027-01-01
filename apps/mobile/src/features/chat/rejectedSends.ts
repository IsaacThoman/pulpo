interface RejectedTurn {
  chatId: string
  inputMessageId: string
  startsChat: boolean
}

/** Both rows of a refused send are local. Only the assistant's id keys the retry data. */
export function rejectedTurnForMessage<T extends RejectedTurn>(
  sends: ReadonlyMap<string, T>,
  message: { chatId?: string; id: string; role: 'user' | 'assistant' },
) {
  const responseId = message.role === 'user' ? message.id.replace(/:input$/, '') : message.id
  const turn = sends.get(responseId)
  if (!turn || turn.chatId !== message.chatId) return undefined
  if (message.role === 'user' && turn.inputMessageId !== message.id) return undefined
  return { responseId, turn }
}

/** Reuse a provisional chat id, but never send a provisional response id as a parent. */
export function sendTarget<T extends RejectedTurn>(
  chatId: string | undefined,
  messages: readonly { id: string; role: string }[],
  sends: ReadonlyMap<string, T>,
) {
  const rejected = chatId ? [...sends.entries()].filter(([, turn]) => turn.chatId === chatId) : []
  const startsChat = !chatId || rejected.some(([, turn]) => turn.startsChat)
  const parentResponseId = startsChat ? null
    : messages.findLast((message) => message.role === 'assistant' && !sends.has(message.id))?.id ?? null
  return { startsChat, parentResponseId, rejected }
}

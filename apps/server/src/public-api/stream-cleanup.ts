type StreamSubscriber =
  | { disconnect(): void }
  | { unsubscribe(): void | Promise<void> }

interface StreamReply {
  readonly writableEnded: boolean
  end(): unknown
}

export function createStreamCloser(subscriber: StreamSubscriber, reply: StreamReply): () => void {
  let closed = false
  return () => {
    if (closed) return
    closed = true
    if ('unsubscribe' in subscriber) {
      void Promise.resolve(subscriber.unsubscribe()).catch(() => undefined)
    } else {
      subscriber.disconnect()
    }
    if (!reply.writableEnded) reply.end()
  }
}

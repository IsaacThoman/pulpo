/** Responses whose start request is on its way, settling true once it reached Pulpo or the offline queue. */
interface PendingStart {
  promise: Promise<boolean>
  finish: (accepted: boolean) => void
}

const responseStarts = new Map<string, PendingStart>()

export function beginResponseStart(responseId: string): (startedOrQueued: boolean) => void {
  // The composer can expose a row while its attachments are still uploading.
  // Its eventual HTTP request completes the same start, including any early Stop.
  const pending = responseStarts.get(responseId)
  if (pending) return pending.finish
  let settle!: (accepted: boolean) => void
  const promise = new Promise<boolean>((resolve) => { settle = resolve })
  const finish = (accepted: boolean) => {
    if (responseStarts.get(responseId)?.promise === promise) responseStarts.delete(responseId)
    settle(accepted)
  }
  responseStarts.set(responseId, { promise, finish })
  return finish
}

export function pendingResponseStart(responseId: string): Promise<boolean> | undefined {
  return responseStarts.get(responseId)?.promise
}

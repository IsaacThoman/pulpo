/**
 * React keys for a reply's timeline segments that survive the fold when the reply finishes.
 * `shown` is either `source` itself or its folded form: one activity holding everything up to
 * the last activity, followed by the final reply. The folded work keeps the key of the first
 * activity it absorbed and the final reply keeps its own keys, so neither remounts, and an
 * expanded work block stays expanded.
 */
export function timelineSegmentKeys(
  source: readonly { kind: string }[],
  shown: readonly { kind: string }[],
): string[] {
  if (shown === source) return source.map((segment, index) => `${segment.kind}:${index}`)
  const firstActivity = source.findIndex((segment) => segment.kind === 'activity')
  const finalReplyOffset = source.length - shown.length
  return shown.map((segment, index) => index === 0 && segment.kind === 'activity'
    ? `activity:${firstActivity}`
    : `${segment.kind}:${index + finalReplyOffset}`)
}

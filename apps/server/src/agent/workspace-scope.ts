/** A scope represents one uninterrupted, forward-moving execution history. */
export function canContinueWorkspaceScope(input: {
  branchReason: string
  parentResponseId: string | null
  activeResponseId: string | null
  predecessorStatus?: string
  continuedFromResponseId?: string | null
}): boolean {
  if (input.branchReason === 'continue') {
    return Boolean(
      input.continuedFromResponseId
      && input.continuedFromResponseId === input.activeResponseId
      && ['failed', 'cancelled'].includes(input.predecessorStatus ?? ''),
    )
  }
  return input.branchReason === 'message'
    && input.parentResponseId === input.activeResponseId
    && (!input.parentResponseId || ['completed', 'failed', 'cancelled', 'incomplete'].includes(input.predecessorStatus ?? ''))
}

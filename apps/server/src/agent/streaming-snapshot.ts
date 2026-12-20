import {
  applyResponseEventToSnapshot,
  type ResponseEvent,
  type ResponseSnapshot,
} from '@pulpo/contracts'

type AgentResponseEventInput = Pick<ResponseEvent, 'type' | 'payload' | 'emittedAt'>

type AgentResponseCheckpointOptions =
  | { terminal?: false }
  | { terminal: true; output: unknown[] }

const FLAT_DELTA_EVENT_TYPES = new Set([
  'response.output_text.delta',
  'response.reasoning_summary_text.delta',
])

function cloneEventPayload(type: string, payload: unknown): unknown {
  if (FLAT_DELTA_EVENT_TYPES.has(type) && payload !== null && typeof payload === 'object' && !Array.isArray(payload)) {
    return { ...(payload as Record<string, unknown>) }
  }
  return structuredClone(payload)
}

export function projectNextAgentResponseEvent(
  current: ResponseSnapshot,
  input: AgentResponseEventInput,
): { event: ResponseEvent; projection: ResponseSnapshot } {
  const event: ResponseEvent = {
    responseId: current.responseId,
    sequence: current.sequence + 1,
    type: input.type,
    payload: cloneEventPayload(input.type, input.payload),
    emittedAt: input.emittedAt,
  }
  return {
    event,
    projection: applyResponseEventToSnapshot(current, event),
  }
}

export function selectAgentResponseCheckpoint(
  projection: ResponseSnapshot,
  options: AgentResponseCheckpointOptions = {},
): Pick<ResponseSnapshot, 'sequence' | 'output'> {
  return {
    sequence: projection.sequence,
    output: options.terminal ? options.output : projection.output,
  }
}

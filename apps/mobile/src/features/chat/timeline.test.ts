import { describe, expect, it } from 'vitest'
import { recalledChatLabel } from './recall-label'
import { activityDurationMs, activityUsesApps, buildLegacyMessageTimeline, buildMessageTimeline, completedActivityLabel, computerWorkspaceLabel, filesPermissionLabel, filesPermissionPlace, pendingFilesPermission, pendingPhoneConfirmation, phoneConfirmationLabel, promptedFilesPermission, promptedPhoneConfirmation, promptExpiryLabel, timelineActivityIsActive, usedWorkspaceScreen, waitingPhoneConfirmation } from './timeline'

describe('buildMessageTimeline', () => {
  it('ignores empty active reasoning while ordinary answer text streams', () => {
    expect(buildMessageTimeline([
      { type: 'reasoning', status: 'in_progress', summary: [{ text: '   ' }] },
      { type: 'message', status: 'in_progress', content: [{ text: 'Answer in progress' }] },
    ], true)).toEqual([{ kind: 'text', text: 'Answer in progress' }])
  })

  it('shows active reasoning after reasoning text is emitted', () => {
    const timeline = buildMessageTimeline([
      { type: 'reasoning', status: 'in_progress', summary: [{ text: 'Checking constraints' }] },
    ], true)
    expect(timeline).toMatchObject([{
      kind: 'activity',
      active: true,
      steps: [{ kind: 'reasoning', text: 'Checking constraints', active: true }],
    }])
    expect(timelineActivityIsActive(timeline, 0, true)).toBe(true)
  })

  it('ends stale reasoning activity as soon as streamed answer text is visible', () => {
    const timeline = buildMessageTimeline([
      { type: 'reasoning', status: 'in_progress', summary: [{ text: 'Finished thinking' }] },
      { type: 'message', status: 'in_progress', content: [{ text: 'Answer in progress' }] },
    ], true)

    expect(timeline).toMatchObject([
      { kind: 'activity', active: true },
      { kind: 'text', text: 'Answer in progress' },
    ])
    expect(timelineActivityIsActive(timeline, 0, true)).toBe(false)
  })

  it('only lets trailing work remain active across multiple agent phases', () => {
    const timeline = buildMessageTimeline([
      { type: 'reasoning', status: 'in_progress', summary: [{ text: 'First thought' }] },
      { type: 'message', status: 'in_progress', content: [{ text: 'Interim answer' }] },
      { type: 'reasoning', status: 'in_progress', summary: [{ text: 'Follow-up thought' }] },
    ], true)

    expect(timeline.map((segment) => segment.kind)).toEqual(['activity', 'text', 'activity'])
    expect(timelineActivityIsActive(timeline, 0, true)).toBe(false)
    expect(timelineActivityIsActive(timeline, 2, true)).toBe(true)
  })

  it('applies response streaming only as a fallback for the final activity', () => {
    const timeline = buildMessageTimeline([
      { type: 'reasoning', status: 'completed', summary: [{ text: 'First thought' }] },
      {
        id: 'compact-1', type: 'pulpo_compaction', phase: 'pre_response', status: 'completed',
        model_id: 'gpt-5', estimated_tokens: 120_000, threshold_tokens: 100_000,
        retained_turns: [], retained_context: [], retained_context_turns: [], summary: 'Summary',
        started_at: '2026-08-04T12:00:00.000Z', duration_ms: 900,
      },
    ], true)

    expect(timeline.map((segment) => segment.kind)).toEqual(['activity', 'activity'])
    expect(timelineActivityIsActive(timeline, 0, true)).toBe(false)
    expect(timelineActivityIsActive(timeline, 1, true)).toBe(true)
  })

  it('matches desktop labels for completed thought and work durations', () => {
    expect(completedActivityLabel([
      { kind: 'reasoning', text: 'Checked constraints', active: false },
    ], 2_400)).toBe('Thought for 2s')
    expect(completedActivityLabel([
      { kind: 'reasoning', text: 'Planned work', active: false, durationMs: 1_000 },
      { kind: 'tool', tool: { type: 'pulpo_tool', status: 'completed', durationMs: 2_500 } },
    ])).toBe('Worked for 4s')
  })

  it('preserves reasoning, tools, and assistant turns in server order', () => {
    const timeline = buildMessageTimeline([
      { type: 'reasoning', status: 'completed', summary: [{ text: 'Plan **A**' }], durationMs: 800 },
      { type: 'message', content: [{ text: 'First answer' }] },
      { type: 'pulpo_tool', id: 'tool-1', tool: 'read', status: 'completed', output: 'done' },
      { type: 'message', content: [{ text: 'Final answer' }] },
    ], true)
    expect(timeline).toMatchObject([
      { kind: 'activity', steps: [{ kind: 'reasoning', text: 'Plan **A**' }] },
      { kind: 'text', text: 'First answer' },
      { kind: 'activity', steps: [{ kind: 'tool', tool: { id: 'tool-1' } }] },
      { kind: 'text', text: 'Final answer' },
    ])
  })

  it('leaves the assistant’s listen-for-a-reply signal out of the work disclosure', () => {
    expect(buildMessageTimeline([
      { type: 'message', content: [{ text: 'Which one?' }] },
      { type: 'pulpo_tool', id: 'await-1', tool: 'assistant_await_reply', status: 'completed' },
    ], true)).toEqual([{ kind: 'text', text: 'Which one?' }])
    expect(buildMessageTimeline([
      { type: 'pulpo_tool', id: 'tool-1', tool: 'read', status: 'completed' },
      { type: 'pulpo_tool', id: 'await-1', tool: 'assistant_await_reply', status: 'running' },
    ], true)).toMatchObject([{ kind: 'activity', active: false, steps: [{ kind: 'tool', tool: { id: 'tool-1' } }] }])
  })

  it('groups recalled sources with subsequent work and labels the disclosure', () => {
    const timeline = buildMessageTimeline([{
      id: 'response-1:recall', type: 'pulpo_recall', status: 'completed',
      sources: [{
        chat_id: '00000000-0000-4000-8000-000000000001',
        response_id: '00000000-0000-4000-8000-000000000002',
        title: 'Earlier architecture chat', updated_at: '2026-08-27T00:00:00.000Z',
        excerpt: 'Use a parallel index generation during model changes.',
      }],
    }, { type: 'pulpo_tool', id: 'tool-1', status: 'completed' }, { type: 'message', content: [{ text: 'Answer' }] }], true)
    const activity = timeline[0]

    expect(activity).toMatchObject({ kind: 'activity', steps: [{ kind: 'recall' }, { kind: 'tool' }] })
    if (activity?.kind !== 'activity') throw new Error('Expected recall activity')
    expect(completedActivityLabel(activity.steps)).toBe('Worked')
    expect(completedActivityLabel([activity.steps[0]!])).toBe('Recalled from 1 chat')
    expect(completedActivityLabel([
      activity.steps[0]!,
      { kind: 'reasoning', text: 'Checked recalled context', active: false },
    ])).toBe('Thought')
    expect(recalledChatLabel(2)).toBe('Recalled from 2 chats')
  })

  it.each([
    { type: 'reasoning', status: 'completed', summary: [{ text: 'Private summary' }] },
    { type: 'reasoning', status: 'in_progress', summary: [{ text: 'Thinking' }] },
    { type: 'pulpo_tool', tool: 'bash', status: 'completed', output: 'Tool output' },
    { type: 'pulpo_tool', tool: 'bash', status: 'running' },
    { type: 'pulpo_workspace', state: 'ready' },
    { type: 'pulpo_workspace', state: 'waiting', position: 2 },
    { type: 'pulpo_recall', status: 'completed', sources: [] },
    { type: 'pulpo_compaction', status: 'completed', summary: 'Context summary' },
    { type: 'pulpo_compaction', status: 'in_progress' },
  ])('hides $type activity ($status $state) when reasoning is off', (item) => {
    expect(buildMessageTimeline([item], false)).toEqual([])
    expect(buildMessageTimeline([
      { type: 'message', content: [{ text: 'Before work' }] },
      item,
      { type: 'message', content: [{ text: 'Answer' }] },
    ], false)).toEqual([
      { kind: 'text', text: 'Before work' },
      { kind: 'text', text: 'Answer' },
    ])
    expect(buildMessageTimeline([item], true)).toMatchObject([{ kind: 'activity' }])
  })

  it('hides a whole work sequence while preserving assistant text and stored output', () => {
    const output = [
      { type: 'pulpo_workspace', state: 'ready' },
      { type: 'pulpo_recall', status: 'completed', sources: [] },
      { type: 'reasoning', status: 'completed', summary: [{ text: 'Plan' }] },
      { type: 'pulpo_tool', tool: 'bash', status: 'completed', output: 'Done' },
      { type: 'message', content: [{ text: 'First answer' }] },
      { type: 'pulpo_compaction', status: 'completed', summary: 'Context' },
      { type: 'pulpo_tool', tool: 'bash', status: 'running' },
      { type: 'message', status: 'in_progress', content: [{ text: 'Final answer' }] },
    ]
    const visible = buildMessageTimeline(output, true)
    expect(buildMessageTimeline(output, false)).toEqual([
      { kind: 'text', text: 'First answer' },
      { kind: 'text', text: 'Final answer' },
    ])
    expect(buildMessageTimeline(output, true)).toEqual(visible)
  })

  it('preserves context compaction as its own activity between assistant turns', () => {
    const timeline = buildMessageTimeline([
      { type: 'message', content: [{ text: 'Before compaction' }] },
      {
        id: 'compact-1', type: 'pulpo_compaction', phase: 'pre_response', status: 'completed',
        model_id: 'gpt-5', estimated_tokens: 120_000, threshold_tokens: 100_000,
        retained_turns: [{ role: 'user', content: 'Keep this' }], retained_context: [],
        retained_context_turns: [], summary: 'Earlier **summary**',
        started_at: '2026-08-04T12:00:00.000Z', duration_ms: 900,
      },
      { type: 'message', content: [{ text: 'After compaction' }] },
    ], true)

    expect(timeline).toMatchObject([
      { kind: 'text', text: 'Before compaction' },
      {
        kind: 'activity', active: false,
        steps: [{ kind: 'compaction', compaction: { id: 'compact-1', summary: 'Earlier **summary**' } }],
      },
      { kind: 'text', text: 'After compaction' },
    ])
  })
})

describe('buildLegacyMessageTimeline', () => {
  it.each([false, true])('hides cached reasoning when streaming is %s', (streaming) => {
    expect(buildLegacyMessageTimeline({
      reasoning: 'Private summary',
      text: 'Answer',
      streaming,
      showReasoning: false,
    })).toEqual([{ kind: 'text', text: 'Answer' }])
  })

  it('does not manufacture thinking activity for an ordinary stream', () => {
    expect(buildLegacyMessageTimeline({
      reasoning: undefined,
      text: '',
      streaming: true,
      showReasoning: true,
    })).toEqual([])
  })

  it('ignores an empty legacy reasoning placeholder', () => {
    expect(buildLegacyMessageTimeline({
      reasoning: '',
      text: '',
      streaming: true,
      showReasoning: true,
    })).toEqual([])
  })

  it('shows legacy reasoning once text is emitted', () => {
    expect(buildLegacyMessageTimeline({
      reasoning: 'Checking constraints',
      text: '',
      streaming: true,
      showReasoning: true,
    })).toMatchObject([{
      kind: 'activity',
      active: true,
      steps: [{ kind: 'reasoning', text: 'Checking constraints', active: true }],
    }])
  })

  it('keeps completed reasoning ahead of the response body', () => {
    expect(buildLegacyMessageTimeline({
      reasoning: 'Checked the constraints',
      text: 'Final answer',
      streaming: false,
      showReasoning: true,
      reasoningDurationMs: 900,
    })).toMatchObject([
      { kind: 'activity', active: false, steps: [{ kind: 'reasoning', text: 'Checked the constraints', durationMs: 900 }] },
      { kind: 'text', text: 'Final answer' },
    ])
  })
})

describe('cost limit pauses', () => {
  it('keeps the pause record in the work block it interrupted', () => {
    const costLimit = {
      id: 'response:cost-limit', type: 'pulpo_cost_limit', status: 'continued', threshold_micros: 100_000,
      limit_micros: 100_000, cost_micros: 120_000, paused_at: '2026-09-24T00:00:00.000Z', agent_turn: 1,
    }
    const timeline = buildMessageTimeline([
      { type: 'pulpo_tool', id: 'tool-1', tool: 'bash', status: 'completed', output: '42', durationMs: 20 },
      costLimit,
      { type: 'message', content: [{ type: 'output_text', text: 'Done' }] },
    ], true)

    expect(timeline).toHaveLength(2)
    const activity = timeline[0]
    expect(activity?.kind === 'activity' && activity.steps.map((step) => step.kind)).toEqual(['tool', 'cost_limit'])
    expect(activity?.kind === 'activity' && activityDurationMs(activity.steps)).toBe(20)
  })
})

describe('Files permission requests', () => {
  const request = (status: string, overrides: Record<string, unknown> = {}) => ({
    id: 'response:files-permission:1', type: 'pulpo_files_permission', status, command: 'ls', path: '',
    requested_at: '2026-11-09T00:00:00.000Z', expires_at: '2026-11-09T00:03:00.000Z', agent_turn: 1, ...overrides,
  })

  it('keeps the request in the work block that asked', () => {
    const timeline = buildMessageTimeline([
      { type: 'pulpo_tool', id: 'tool-1', tool: 'bash', status: 'completed', output: '', durationMs: 30 },
      request('allowed'),
      { type: 'message', content: [{ type: 'output_text', text: 'Found it' }] },
    ], true)

    expect(timeline).toHaveLength(2)
    const activity = timeline[0]
    expect(activity?.kind === 'activity' && activity.steps.map((step) => step.kind)).toEqual(['tool', 'files_permission'])
    expect(activity?.kind === 'activity' && activityDurationMs(activity.steps)).toBe(30)
  })

  it('skips malformed requests', () => {
    expect(buildMessageTimeline([{ type: 'pulpo_files_permission', id: 'x', status: 'nope' }], true)).toEqual([])
  })

  it('finds the request a reply waits on only while it can be answered', () => {
    const now = Date.parse('2026-11-09T00:01:00.000Z')
    const output = [request('denied', { id: 'first' }), request('awaiting_decision')]
    expect(pendingFilesPermission(output, true, now)?.id).toBe('response:files-permission:1')
    expect(pendingFilesPermission(output, false, now)).toBeUndefined()
    expect(pendingFilesPermission(output, true, Date.parse('2026-11-09T00:03:00.000Z'))).toBeUndefined()
    expect(pendingFilesPermission([request('allowed')], true, now)).toBeUndefined()
  })

  it('keeps prompting for the latest request while the reply runs, expired or not, until it is answered', () => {
    expect(promptedFilesPermission([request('denied', { id: 'first' }), request('awaiting_decision')], true)?.id).toBe('response:files-permission:1')
    expect(promptedFilesPermission([request('expired')], true)?.status).toBe('expired')
    expect(promptedFilesPermission([request('awaiting_decision', { id: 'first' }), request('allowed')], true)).toBeUndefined()
    expect(promptedFilesPermission([request('awaiting_decision')], false)).toBeUndefined()
    expect(promptedFilesPermission([request('awaiting_decision'), { type: 'pulpo_files_permission', status: 'nope' }], true)?.status).toBe('awaiting_decision')
  })

  it('describes each answer', () => {
    const parse = (status: string) => buildMessageTimeline([request(status)], true)
    const label = (status: string, live = false) => {
      const step = parse(status)[0]
      if (step?.kind !== 'activity' || step.steps[0]?.kind !== 'files_permission') throw new Error('missing step')
      return filesPermissionLabel(step.steps[0].filesPermission, live)
    }
    expect(label('allowed')).toBe('Allowed to look through your Files in this chat')
    expect(label('always_allowed')).toBe('Allowed to look through your Files')
    expect(label('denied')).toBe('Not allowed to look through your Files')
    expect(label('expired')).toBe('Didn’t get an answer about your Files')
    expect(label('awaiting_decision')).toBe('Didn’t get an answer about your Files')
    expect(label('awaiting_decision', true)).toBe('Waiting for your answer about Files')
  })

  it('names the place it asked about', () => {
    expect(filesPermissionPlace({ path: '' })).toBe('My files')
    expect(filesPermissionPlace({ path: '/' })).toBe('My files')
    expect(filesPermissionPlace({ path: 'Projects/Plans/' })).toBe('“Projects/Plans”')
  })
})

describe('phone confirmations', () => {
  const request = (status: string, overrides: Record<string, unknown> = {}) => ({
    id: 'response:phone-confirmation:1', type: 'pulpo_phone_confirmation', status, tool: 'alarm_set', capability: 'clock',
    title: 'Set an alarm', summary: 'Allow Pulpo to set an alarm on your phone?', details: [{ label: 'Time', value: '7:00 AM' }],
    requested_at: '2026-11-09T00:00:00.000Z', expires_at: '2026-11-09T00:03:00.000Z', agent_turn: 1, ...overrides,
  })
  const now = Date.parse('2026-11-09T00:01:00.000Z')
  const steps = (output: unknown[]) => {
    const activity = buildMessageTimeline(output, true)[0]
    if (activity?.kind !== 'activity') throw new Error('missing activity')
    return activity.steps
  }

  it('keeps the confirmation in the work block that asked, without counting toward its duration', () => {
    const activity = steps([{ type: 'pulpo_tool', id: 'tool-1', tool: 'alarm_set', status: 'completed', output: '', durationMs: 30 }, request('allowed')])
    expect(activity.map((step) => step.kind)).toEqual(['tool', 'phone_confirmation'])
    expect(activityDurationMs(activity)).toBe(30)
  })

  it('finds the confirmation a reply waits on only while it can be answered', () => {
    const output = [request('denied', { id: 'first' }), request('awaiting_decision')]
    expect(pendingPhoneConfirmation(output, true, now)?.id).toBe('response:phone-confirmation:1')
    expect(pendingPhoneConfirmation(output, false, now)).toBeUndefined()
    expect(pendingPhoneConfirmation(output, true, Date.parse('2026-11-09T00:03:00.000Z'))).toBeUndefined()
    expect(pendingPhoneConfirmation([request('allowed')], true, now)).toBeUndefined()
    expect(waitingPhoneConfirmation(steps(output), true, now)?.id).toBe('response:phone-confirmation:1')
    expect(waitingPhoneConfirmation(steps(output), false, now)).toBeUndefined()
  })

  it('keeps prompting for an unanswered confirmation while the reply runs', () => {
    expect(promptedPhoneConfirmation([request('awaiting_decision')], true)?.id).toBe('response:phone-confirmation:1')
    expect(promptedPhoneConfirmation([request('expired')], true)?.status).toBe('expired')
    expect(promptedPhoneConfirmation([request('denied')], true)).toBeUndefined()
    expect(promptedPhoneConfirmation([request('awaiting_decision')], false)).toBeUndefined()
  })

  it('describes each answer', () => {
    const label = (status: string, live = false) => {
      const step = steps([request(status)])[0]
      if (step?.kind !== 'phone_confirmation') throw new Error('missing step')
      return phoneConfirmationLabel(step.phoneConfirmation, live)
    }
    expect(label('allowed')).toBe('Allowed to set an alarm')
    expect(label('denied')).toBe('Not allowed to set an alarm')
    expect(label('expired')).toBe('Didn’t get an answer to “Set an alarm”')
    expect(label('awaiting_decision')).toBe('Didn’t get an answer to “Set an alarm”')
    expect(label('awaiting_decision', true)).toBe('Waiting for your OK to set an alarm')
  })
})

describe('computerWorkspaceLabel', () => {
  it('names the user\'s computer for a full-access run and nothing for a cloud workspace', () => {
    expect(computerWorkspaceLabel({ type: 'pulpo_workspace', state: 'provisioning', computer: true })).toBe('Connecting to your computer…')
    expect(computerWorkspaceLabel({ type: 'pulpo_workspace', state: 'ready', computer: true })).toBe('Using your computer')
    expect(computerWorkspaceLabel({ type: 'pulpo_workspace', state: 'unavailable', computer: true })).toBe("Your computer isn't connected")
    expect(computerWorkspaceLabel({ type: 'pulpo_workspace', state: 'ready' })).toBeNull()
  })

  it('ignores a computer changes item in the timeline', () => {
    expect(buildMessageTimeline([
      { type: 'pulpo_computer_changes', id: 'cc', session_id: 's', applied: 1, suggested: 0 },
      { type: 'message', content: [{ text: 'Done' }] },
    ], true)).toEqual([{ kind: 'text', text: 'Done' }])
  })
})

describe('usedWorkspaceScreen', () => {
  const appTool = { type: 'pulpo_tool', tool: 'app_click', status: 'completed', arguments: { app: 'Chromium' } }

  it('offers the screen of a cloud workspace whose reply used the app tools', () => {
    expect(usedWorkspaceScreen([{ type: 'pulpo_workspace', state: 'ready' }, appTool])).toBe(true)
  })

  it('never offers it for a run on the user\'s own computer', () => {
    expect(usedWorkspaceScreen([{ type: 'pulpo_workspace', state: 'ready', computer: true }, appTool])).toBe(false)
  })

  it('needs app tool activity and a workspace', () => {
    expect(usedWorkspaceScreen([{ type: 'pulpo_workspace', state: 'ready' }, { type: 'pulpo_tool', tool: 'bash' }])).toBe(false)
    expect(usedWorkspaceScreen([appTool])).toBe(false)
    expect(usedWorkspaceScreen(undefined)).toBe(false)
  })

  it('finds the activity block that shows the app steps', () => {
    const timeline = buildMessageTimeline([
      { type: 'pulpo_workspace', state: 'ready' },
      { type: 'pulpo_tool', tool: 'bash', status: 'completed' },
      { type: 'message', content: [{ text: 'Opening the site.' }] },
      appTool,
    ], true)
    const blocks = timeline.filter((segment) => segment.kind === 'activity')
    expect(blocks.map((segment) => activityUsesApps(segment.steps))).toEqual([false, true])
  })
})

describe('promptExpiryLabel', () => {
  it('counts down in minutes and seconds, rounding up to the next second', () => {
    expect(promptExpiryLabel(272_000)).toBe('Expires in 4:32')
    expect(promptExpiryLabel(59_001)).toBe('Expires in 1:00')
    expect(promptExpiryLabel(5_000)).toBe('Expires in 0:05')
  })

  it('shows hours for long requests and never goes below zero', () => {
    expect(promptExpiryLabel(3_725_000)).toBe('Expires in 1:02:05')
    expect(promptExpiryLabel(-1_000)).toBe('Expires in 0:00')
  })
})

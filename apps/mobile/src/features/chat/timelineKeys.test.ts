import { collapseIntermediateReplies } from '@pulpo/client-core'
import { expect, it } from 'vitest'
import { timelineSegmentKeys } from './timelineKeys'

const text = (value: string) => ({ kind: 'text' as const, text: value })
const activity = (name: string) => ({ kind: 'activity' as const, steps: [{ kind: name }], active: false })

it('keys an unfolded timeline by position', () => {
  const timeline = [activity('reasoning'), text('Answer')]
  expect(timelineSegmentKeys(timeline, timeline)).toEqual(['activity:0', 'text:1'])
})

it('keeps the work block and the final reply keyed as they streamed once the reply folds', () => {
  const streamed = [text('Let me search.'), activity('tool'), text('Here is what I found.')]
  const folded = collapseIntermediateReplies(streamed)
  expect(folded).not.toBe(streamed)
  expect(timelineSegmentKeys(streamed, streamed)).toEqual(['text:0', 'activity:1', 'text:2'])
  expect(timelineSegmentKeys(streamed, folded)).toEqual(['activity:1', 'text:2'])
})

it('folds several rounds of work into the first block and keeps a multi-part final reply', () => {
  const streamed = [
    activity('reasoning'), text('Checking.'), activity('tool'), text('One more.'), activity('tool'),
    text('Part one.'), text('Part two.'),
  ]
  const folded = collapseIntermediateReplies(streamed)
  expect(timelineSegmentKeys(streamed, folded)).toEqual(['activity:0', 'text:5', 'text:6'])
  const streamedKeys = timelineSegmentKeys(streamed, streamed)
  expect(timelineSegmentKeys(streamed, folded).slice(1)).toEqual(streamedKeys.slice(5))
})

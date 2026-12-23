/** Tests of the local streaming-activity registry behind the sidebar's "processing" indicator. */
import { beforeEach, describe, expect, it } from 'vitest'
import {
  markConversationStreaming,
  markLaneStreaming,
  resetStreamActivity,
  streamingConversationIds,
  streamingLanes,
} from './stream-activity'

beforeEach(() => resetStreamActivity())

describe('stream activity', () => {
  /** Scenario: a turn starts and finishes on one chat; repeated marks are idempotent. */
  it('tracks start and end of turns', () => {
    markConversationStreaming('a', true)
    markConversationStreaming('a', true)
    markConversationStreaming('b', true)
    expect(streamingConversationIds().sort()).toEqual(['a', 'b'])
    markConversationStreaming('a', false)
    expect(streamingConversationIds()).toEqual(['b'])
  })

  /** Scenario: two lanes work together; the snapshot is a new set only when something changed. */
  it('tracks the working lanes', () => {
    markLaneStreaming('main', true)
    markLaneStreaming('side-1', true)
    const both = streamingLanes()
    markLaneStreaming('main', true)
    expect(streamingLanes()).toBe(both)
    markLaneStreaming('main', false)
    expect([...streamingLanes()]).toEqual(['side-1'])
  })

  /** Scenario: a blank conversation id (new chat not yet created) is never recorded. */
  it('ignores an empty id', () => {
    markConversationStreaming('', true)
    expect(streamingConversationIds()).toEqual([])
  })
})

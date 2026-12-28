/**
 * Unit tests of the `ask_user` tool's pure logic (pi/extensions/aion-ask-utils.ts): tolerance to what
 * models send, decoding of the UI's reply and the text the model gets back.
 */
import { describe, expect, it } from 'vitest'
import { decodeReply, encodeRequest, normalizeQuestions, resultText, type UserQuestion } from '../../../pi/extensions/aion-ask-utils'
import { parseQuestionTitle } from '../domain/questions'

const q: UserQuestion = { question: 'Format?', options: [{ label: 'PDF' }, { label: 'Word' }], multiSelect: false }

describe('normalizeQuestions', () => {
  /** Scenario: string options, duplicates, an "Other" option and an empty question, as small models send. */
  it('tidies sloppy arguments', () => {
    const r = normalizeQuestions([{ question: ' Format? ', options: ['PDF', 'PDF', { label: 'Word' }, 'Altro...', 'Other'] }, { question: ' ' }])
    expect(r).toEqual({ ok: true, questions: [q] })
  })

  /** Scenario: no usable question is an error for the model; more than the soft limit is not. */
  it('refuses only a call without questions', () => {
    expect(normalizeQuestions([]).ok).toBe(false)
    expect(normalizeQuestions(undefined).ok).toBe(false)
    const many = normalizeQuestions(Array.from({ length: 9 }, (_, i) => ({ question: `q${i}` })))
    expect(many.ok && many.questions.length).toBe(9)
  })
})

describe('request and reply', () => {
  /** Scenario: the UI's own parser reads exactly what the extension sends (the two sides of the contract). */
  it('is understood by the UI', () => {
    expect(parseQuestionTitle(encodeRequest([q]))).toEqual([q])
  })

  /** Scenario: labels that were not offered are ignored; free text is kept. */
  it('decodes answers', () => {
    const raw = JSON.stringify({ answers: [{ selected: ['Word', 'Hacked'], text: ' A4 ' }] })
    expect(decodeReply(raw, [q])).toEqual({ kind: 'answered', answers: [{ selected: ['Word'], text: 'A4' }] })
  })

  /** Scenario: timeout (undefined), garbage and skip are told apart. */
  it('recognises no answer and skip', () => {
    expect(decodeReply(undefined, [q]).kind).toBe('unanswered')
    expect(decodeReply('nope', [q]).kind).toBe('unanswered')
    expect(decodeReply('{"skipped":true}', [q]).kind).toBe('skipped')
  })
})

describe('resultText', () => {
  const answered = { kind: 'answered' as const, answers: [{ selected: ['Word'], text: 'A4' }] }

  it('gives the model questions, choices and free text', () => {
    expect(resultText([q], answered, 1)).toContain("1. Format?\n   Answer: Word; (in the user's words) A4")
  })

  /** Scenario: the soft limit adds a reminder from the fourth question on. */
  it('reminds the soft limit', () => {
    expect(resultText([q], answered, 3)).not.toContain('Do not ask more')
    expect(resultText([q], answered, 4)).toContain('Do not ask more')
  })

  it('tells the agent to go on when nobody answers', () => {
    expect(resultText([q], { kind: 'unanswered' }, 1)).toContain('within 5 minutes')
    expect(resultText([q], { kind: 'skipped' }, 1)).toContain('most reasonable assumption')
    // App in the tray: the agent decides and reports its choices at the end.
    expect(resultText([q], { kind: 'away' }, 0)).toMatch(/not shown.*final answer/s)
  })
})

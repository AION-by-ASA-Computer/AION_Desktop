/**
 * Questions the agent asks the user with the `ask_user` tool (pi extension `aion-ask`).
 *
 * Role: UI side of the contract defined in `pi/extensions/aion-ask-utils.ts`: the types, the validation of
 * what arrives from pi (or from a saved chat) and the text of the answers. Used by the pi adapter
 * (`translate.ts`, `chat.ts`), the plan state, the question card and the plan questions dialog.
 */

/** Title prefix of the pi dialog request that carries questions; the rest is JSON `{v:1, questions}`. */
export const QUESTION_TITLE = 'aion-question:'

/** Name of the tool: its generic tool card is not shown, the question card replaces it. */
export const ASK_USER_TOOL = 'ask_user'

/** One question; the UI always adds a free-text box, so `options` may be empty. */
export interface UserQuestion {
  question: string
  options: { label: string; description?: string }[]
  multiSelect: boolean
}

/** Answer to the question with the same index: chosen labels and/or free text (both may be empty). */
export interface QuestionAnswer {
  selected: string[]
  text: string
}

/** Reads a list of questions from untyped JSON; null when there is nothing that can be shown. */
export function parseQuestions(raw: unknown): UserQuestion[] | null {
  if (!Array.isArray(raw)) return null
  const questions = raw.flatMap((entry): UserQuestion[] => {
    const q = entry as Partial<UserQuestion> | null
    if (!q || typeof q.question !== 'string' || !q.question.trim()) return []
    const options = (Array.isArray(q.options) ? q.options : [])
      .filter((o) => o && typeof o.label === 'string' && o.label)
      .map((o) => ({ label: o.label, ...(typeof o.description === 'string' && o.description ? { description: o.description } : {}) }))
    return [{ question: q.question, options, multiSelect: q.multiSelect === true }]
  })
  // All or nothing: answers are matched by index, so a dropped question would shift the others.
  return questions.length > 0 && questions.length === raw.length ? questions : null
}

/** Questions in the title of a pi `input` request; null when the title is not a valid question request. */
export function parseQuestionTitle(title: string): UserQuestion[] | null {
  try {
    const request = JSON.parse(title.slice(QUESTION_TITLE.length)) as { v?: unknown; questions?: unknown } | null
    return request?.v === 1 ? parseQuestions(request.questions) : null
  } catch {
    return null
  }
}

/** True when the user chose or wrote something. */
export const isAnswered = (a: QuestionAnswer | undefined): boolean => Boolean(a && (a.selected.length > 0 || a.text.trim()))

/** One-line text of an answer, "" when the question was left blank. */
export const answerText = (a: QuestionAnswer | undefined): string =>
  a ? [...a.selected, a.text.trim()].filter(Boolean).join('; ') : ''

/** Markdown list "question → answer", sent as the user's message when the questions came with a plan. */
export function answersMarkdown(questions: UserQuestion[], answers: QuestionAnswer[]): string {
  return questions
    .map((q, i) => `${i + 1}. **${q.question.replace(/\s+/g, ' ').trim()}**\n   ${answerText(answers[i]).replace(/\n+/g, '\n   ')}`)
    .join('\n')
}

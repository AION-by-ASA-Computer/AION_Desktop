/**
 * State of a set of agent questions shown one at a time: the answers and the question on screen.
 *
 * Role: shared by the card in the chat (`QuestionCard`) and by the dialog of the plan questions
 * (`PlanQuestionsDialog`), which differ only in whether a question may be left blank.
 */
import { useState } from 'react'

import { isAnswered, type QuestionAnswer, type UserQuestion } from '@/domain/questions'

/**
 * @param questions the questions, fixed for the life of the component
 * @param required true when the user cannot go past a question without answering it (plan questions)
 */
export function useQuestionSteps(questions: UserQuestion[], required: boolean) {
  const [answers, setAnswers] = useState<QuestionAnswer[]>(() => questions.map(() => ({ selected: [], text: '' })))
  const [step, setStep] = useState(0)
  const isLast = step === questions.length - 1
  return {
    answers,
    setAnswers,
    step,
    isFirst: step === 0,
    isLast,
    /** The question on screen may be left behind. */
    canGoNext: !isLast && (!required || isAnswered(answers[step])),
    /** All the answers may be sent: every one when required, otherwise at least one ("Skip" covers none). */
    canSend: isLast && (required ? answers.every(isAnswered) : answers.some(isAnswered)),
    back: () => setStep((s) => Math.max(0, s - 1)),
    next: () => setStep((s) => Math.min(questions.length - 1, s + 1)),
  }
}

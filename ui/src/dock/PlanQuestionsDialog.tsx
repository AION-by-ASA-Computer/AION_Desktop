/**
 * PlanQuestionsDialog: the questions the agent left while planning (`ask_user` in Plan Mode).
 *
 * Role: they must be answered before the plan can be approved. `ChatView` opens the dialog when the
 * planning turn ends and it shows the questions one at a time; the user may close it to read the plan and reopen it from the plan tab or card.
 * It stays mounted while closed (rendering nothing) so half-written answers survive that; `ChatView`
 * gives it a key per plan revision, so new questions start blank. The answers are sent as a message in
 * plan mode and the agent revises the plan with them.
 */
import { MessageCircleQuestion } from 'lucide-react'

import { QuestionForm } from '@/chat/components/QuestionForm'
import { useQuestionSteps } from '@/chat/lib/use-question-steps'
import { ModalShell, primaryBtn, secondaryBtn } from '@/components/ui/ModalShell'
import type { QuestionAnswer, UserQuestion } from '@/domain/questions'
import { useT } from '@/i18n/use-t'

type Props = {
  open: boolean
  questions: UserQuestion[]
  onClose: () => void
  /** Called once every question has an answer. */
  onSubmit: (answers: QuestionAnswer[]) => void
}

export function PlanQuestionsDialog({ open, questions, onClose, onSubmit }: Props) {
  const t = useT()
  const steps = useQuestionSteps(questions, true)
  if (!open) return null
  /** Main button and Ctrl+Enter: next question, or send after the last. */
  const advance = () => {
    if (steps.canGoNext) steps.next()
    else if (steps.canSend) onSubmit(steps.answers)
  }
  return (
    <ModalShell
      icon={<MessageCircleQuestion className="h-5 w-5" />}
      title={t('desktop.questions.plan_title')}
      subtitle={t('desktop.questions.plan_subtitle')}
      closeLabel={t('desktop.questions.plan_later')}
      onClose={onClose}
      footer={
        <>
          <button type="button" onClick={onClose} className={`${secondaryBtn} mr-auto`}>
            {t('desktop.questions.plan_later')}
          </button>
          {steps.isFirst ? null : (
            <button type="button" onClick={steps.back} className={secondaryBtn}>
              {t('desktop.questions.back')}
            </button>
          )}
          <button
            type="button"
            disabled={!(steps.canGoNext || steps.canSend)}
            // The second click of a double click on "Next" must not land on "Send".
            onClick={(e) => (steps.isLast && e.detail > 1 ? undefined : advance())}
            className={primaryBtn}
          >
            {t(steps.isLast ? 'desktop.questions.plan_send' : 'desktop.questions.next')}
          </button>
        </>
      }
    >
      <div className="text-sm">
        <QuestionForm questions={questions} answers={steps.answers} step={steps.step} onChange={steps.setAnswers} onSubmit={advance} />
      </div>
    </ModalShell>
  )
}

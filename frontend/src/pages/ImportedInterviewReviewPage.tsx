import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { getAdminInterview } from '../api/interviews';
import { CodePanel } from '../components/interview/CodePanel';
import { InterviewRecordingCard } from '../components/interview/InterviewRecordingCard';
import { Alert, Badge, Button, Card, PageHeader, Spinner } from '../components/ui';
import type { BadgeVariant } from '../components/ui';
import type { A2Match, A2Question, A2Result, A2Step, A2TheirCode, AdminInterview } from '../types/interview';
import { STATUS_LABELS, STATUS_VARIANTS, answerTimings, formatDateTime, formatTaken } from '../utils/interview';
import type { AnswerTiming } from '../utils/interview';
import styles from './ImportedInterviewReviewPage.module.css';

/** What each case means, in words (the server sends the same text as caseMeaning). */
const CASE_MEANING: Record<number, string> = {
  1: 'right idea, right code',
  2: 'right idea, buggy code',
  3: 'wrong idea, right code',
  4: 'wrong idea, buggy code',
};

const RESULT_VARIANT: Record<A2Result, BadgeVariant> = { right: 'success', partly: 'warning', wrong: 'danger', unclear: 'neutral', "don't know": 'neutral' };

const STEP_NAMES: Record<string, string> = {
  logic: 'Main question (logic)',
  compileError: 'Compile error',
  compileErrorOutside: 'Compile error',
  whatIf: 'What-if output on their code',
  whatIfState: 'What-if state on their code',
  predictBuggy: 'Predict on their buggy code',
  debug: 'Why does it give that?',
  change: 'What would you change?',
  stepQuestion: 'Step question on the main input',
  backup: 'Backup question (C++ concept)',
  smallLogic: 'Smaller logic question',
};

const MATCH_VARIANT: Record<A2Match, BadgeVariant> = { yes: 'success', no: 'danger', 'no value': 'neutral' };

/** What their code gives, in words: the value, or that it crashed or timed out. */
const theirCodeText = (theirCode: A2TheirCode) => (theirCode.status === 'ok' ? text(theirCode.output) : theirCode.status);

const KIND_TEXT: Record<A2Step['kind'], string> = { logic: 'logic answer', code: 'code answer', compile: 'compile answer', concept: 'concept answer' };
const SOURCE_TEXT: Record<string, string> = {
  spec: 'the spec',
  code: 'what their code does',
  'code (plan)': 'what their code does (from the plan: the run could not be made)',
  model: 'judged by the checker model',
  compiler: 'the compiler message',
  key: 'the fixed key of the backup question',
};

const text = (value: string | number | boolean | null | undefined) => (value === null || value === undefined || value === '' ? '–' : String(value));

/** The two match flags of a value answer. Nothing for an answer that has none (an explanation, or an interview from before the flags). */
function MatchFlags({ step }: { step: A2Step }) {
  if (!step.matchesSpec && !step.matchesCode && !step.matchesKey) return null;
  return (
    <div className={styles.muted}>
      {step.matchesSpec && (
        <>
          Matches spec: <Badge variant={MATCH_VARIANT[step.matchesSpec]}>{step.matchesSpec}</Badge>{' '}
        </>
      )}
      {step.matchesCode && (
        <>
          Matches their code: <Badge variant={MATCH_VARIANT[step.matchesCode]}>{step.matchesCode}</Badge>
        </>
      )}
      {step.matchesKey && (
        <>
          Matches key: <Badge variant={MATCH_VARIANT[step.matchesKey]}>{step.matchesKey}</Badge>
        </>
      )}
    </div>
  );
}

/** "Case 2: right idea, buggy code", or what a function without follow-ups is. */
function caseTitle(question: A2Question): string {
  if (question.case !== null) return `Case ${question.case}: ${question.caseMeaning ?? CASE_MEANING[question.case]}`;
  if (question.kind === 'compileError' || question.kind === 'compileErrorOutside') return 'Compile error: their code does not compile';
  if (!question.hasFollowUps) return 'No code to ask about: logic question only';
  return 'Not decided yet';
}

function stepTitle(step: A2Step, question: A2Question): string {
  if (step.step === 'clarify') return 'Clarify (not a follow-up)';
  if (step.step === 'main') return STEP_NAMES[question.kind] ?? 'Main question';
  return `Follow-up ${step.step === 'followUp1' ? 1 : 2}: ${STEP_NAMES[step.type] ?? step.type}`;
}

function ResultCell({ step }: { step: A2Step }) {
  if (step.skipped) return <span className={styles.muted}>Skipped: {step.skipped}</span>;
  if (step.result === null) return <>–</>;
  return (
    <>
      <Badge variant={RESULT_VARIANT[step.result]}>{step.result}</Badge>{' '}
      <span className={styles.muted}>{step.method === 'model' ? 'judged by the model' : 'compared'}</span>
      {step.label && <div className={styles.muted}>{step.label}</div>}
      {step.quote && <div className={styles.quote}>“{step.quote}”</div>}
      {step.note && <div className={styles.muted}>{step.note}</div>}
    </>
  );
}

/** The path of one function: every question that was asked, in order. */
function PathTable({ question, timings }: { question: A2Question; timings: Map<string, AnswerTiming> }) {
  return (
    <table className={styles.table}>
      <caption className={styles.caption}>Path of {question.function}</caption>
      <thead>
        <tr>
          <th scope="col">Question</th>
          <th scope="col">Kind</th>
          <th scope="col">Expected answer</th>
          <th scope="col">Student answer</th>
          <th scope="col">Result</th>
        </tr>
      </thead>
      <tbody>
        {question.path.map((step, index) => {
          const timing = timings.get(`${question.index}:${index}`);
          const taken = timing ? formatTaken(timing.ms) : null;
          return (
          <tr key={index}>
            <th scope="row">
              {stepTitle(step, question)}
              {step.text && <div className={styles.asked}>{step.skipped ? '' : step.text}</div>}
            </th>
            <td>{KIND_TEXT[step.kind]}</td>
            <td>
              {text(step.expected)}
              {step.expectedSource && <div className={styles.muted}>{SOURCE_TEXT[step.expectedSource] ?? step.expectedSource}</div>}
              {step.theirCode && (
                <div className={styles.muted}>
                  Their code gives: <strong>{theirCodeText(step.theirCode)}</strong> on {step.theirCode.input}
                </div>
              )}
              {step.mismatch && (
                <div className={styles.flag}>
                  {step.mismatch.kind === 'runtime_unavailable' ? 'The run could not be made: the plan’s answer was used.' : 'The run differs from the plan’s answer.'}
                </div>
              )}
            </td>
            <td>
              {text(step.studentAnswer)}
              <MatchFlags step={step} />
              {step.studentAnswer !== null && step.studentAnswer !== undefined && (
                <div className={styles.muted}>
                  {timing && timing.answeredAt ? (
                    <>
                      {formatDateTime(timing.answeredAt)}
                      {taken ? ` · ${taken} after the question was shown` : ' · the time since the question was shown was not stored'}
                    </>
                  ) : (
                    'The time of this answer was not stored.'
                  )}
                </div>
              )}
            </td>
            <td>
              <ResultCell step={step} />
            </td>
          </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** One row per function: the case and the final label. */
function SummaryTable({ questions }: { questions: A2Question[] }) {
  return (
    <table className={styles.table}>
      <caption className={styles.caption}>Summary: one row per function</caption>
      <thead>
        <tr>
          <th scope="col">Function</th>
          <th scope="col">Their code</th>
          <th scope="col">Case</th>
          <th scope="col">Label</th>
        </tr>
      </thead>
      <tbody>
        {questions.map((question) => (
          <tr key={question.index}>
            <th scope="row">
              {question.function}
              {question.replaces ? <span className={styles.muted}> (replaces {question.replaces})</span> : null}
            </th>
            <td>{question.codeRight === true ? 'right' : question.codeRight === false ? 'wrong' : question.hasFollowUps ? 'unknown' : '–'}</td>
            <td>{caseTitle(question)}</td>
            <td>
              <strong>{question.label ?? 'not finished'}</strong>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** The instructor's view of one interview-only interview: the case and the path of each function, and its final label. */
export function ImportedInterviewReviewPage() {
  const { interviewId = '' } = useParams();
  const navigate = useNavigate();
  const [interview, setInterview] = useState<AdminInterview | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    getAdminInterview(interviewId)
      .then((data) => {
        if (!cancelled) setInterview(data);
      })
      .catch((failure: unknown) => {
        if (!cancelled) setError(failure instanceof Error && failure.message ? failure.message : 'Could not load this interview.');
      });
    return () => {
      cancelled = true;
    };
  }, [interviewId]);

  const questions = interview?.a2?.questions ?? [];
  const timings = answerTimings(questions, interview?.turns ?? [], interview?.startedAt);

  return (
    <div className={styles.page}>
      <PageHeader
        title="Interview review"
        subtitle="Assignment 02"
        actions={
          <Button variant="secondary" onClick={() => navigate('/assessments')}>
            Back to assessments
          </Button>
        }
      />
      {error && <Alert variant="danger">{error}</Alert>}
      {!error && !interview && (
        <p className={styles.muted} role="status">
          <Spinner size="sm" decorative /> Loading…
        </p>
      )}
      {interview && (
        <>
          <Card headingLevel={2} title="Summary">
            <dl className={styles.facts}>
              <div>
                <dt>Status</dt>
                <dd>
                  <Badge variant={STATUS_VARIANTS[interview.status]}>{STATUS_LABELS[interview.status]}</Badge>
                  {interview.isPractice && (
                    <>
                      {' '}
                      <Badge variant="warning">Practice</Badge>
                    </>
                  )}
                </dd>
              </div>
              <div>
                <dt>Started</dt>
                <dd>{formatDateTime(interview.startedAt)}</dd>
              </div>
              <div>
                <dt>Ended</dt>
                <dd>{formatDateTime(interview.endedAt)}</dd>
              </div>
            </dl>
            {interview.abandoned && (
              <Alert variant="warning" title="Abandoned">
                <p className={styles.muted}>
                  The student left before finishing{interview.abandoned.at ? ` (${formatDateTime(interview.abandoned.at)})` : ''}. Their answers up to then are kept.{' '}
                  {interview.abandoned.lastAnsweredStep
                    ? `Last answered step: ${interview.abandoned.lastAnsweredStep.function}, ${interview.abandoned.lastAnsweredStep.step} (question ${interview.abandoned.lastAnsweredStep.question}).`
                    : 'Nothing had been answered.'}
                </p>
              </Alert>
            )}
            {questions.length > 0 && <SummaryTable questions={questions} />}
          </Card>

          {questions.map((question) => (
            <Card key={question.index} headingLevel={2} title={`${question.function}: ${caseTitle(question)}`}>
              {question.caseNote && <p className={styles.muted}>{question.caseNote}</p>}
              {question.path.length > 0 ? <PathTable question={question} timings={timings} /> : <p className={styles.muted}>Not reached.</p>}
              <p className={styles.label}>
                Final label: <strong>{question.label ?? 'not finished'}</strong>
              </p>
            </Card>
          ))}
          {!interview.a2 && <Alert variant="info">This interview has no per-function log.</Alert>}

          <InterviewRecordingCard interviewId={interview.interviewId} recording={interview.recording} />

          <Card headingLevel={2} title="Conversation">
            <ul className={styles.turns}>
              {interview.turns.map((turn, index) => (
                <li key={index}>
                  <strong>{turn.role === 'host' ? 'Interviewer' : 'Student'}:</strong> {turn.text}
                </li>
              ))}
            </ul>
          </Card>

          <CodePanel title="functions.cpp" code={interview.code} collapsible={false} />
        </>
      )}
    </div>
  );
}

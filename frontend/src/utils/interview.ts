import type { A2Question, AdminInterview, AdminRawTurn, CodeVersion, AdminMainQuestion, ChatInterview, InterviewStatus, RubricSummaryItem, StudentInterview } from '../types/interview';

/** Student view -> what the chat shows. */
export function chatFromStudentView(view: StudentInterview): ChatInterview {
  return {
    interviewId: view.interviewId,
    status: view.status,
    deadline: view.deadline ?? new Date(Date.parse(view.serverNow) + view.timeLeftMs).toISOString(),
    serverNow: view.serverNow,
    receivedAt: performance.now(),
    code: view.code ?? null,
    codeVersion: view.codeVersion ?? null,
    turns: view.turns,
    currentQuestion: view.currentQuestion,
    questionNumber: view.progress.questionNumber,
    questionCount: view.progress.questionCount,
  };
}

/**
 * Instructor view -> what the chat shows. Used for a practice interview, which the admin takes through the same screen as a
 * student. The admin view has no "current question" or progress, so they are worked out from the turns.
 */
export function chatFromAdminView(view: AdminInterview, questionCount: number | null): ChatInterview {
  const turns = view.turns.map(({ role, text, createdAt }) => ({ role, text, createdAt }));
  const last = turns[turns.length - 1];
  return {
    interviewId: view.interviewId,
    status: view.status,
    deadline: view.deadline ?? new Date(Date.parse(view.serverNow) + view.timeLeftMs).toISOString(),
    serverNow: view.serverNow,
    receivedAt: performance.now(),
    code: view.code,
    turns,
    currentQuestion: view.status === 'in_progress' && last?.role === 'host' ? last.text : null,
    questionNumber: view.turns.filter((turn) => turn.role === 'host' && turn.kind === 'main').length,
    questionCount,
  };
}

/** "Question 2 of 5" for the top bar, or null before the first question (or when it is over). */
export function progressLabel(chat: Pick<ChatInterview, 'status' | 'questionNumber' | 'questionCount'> | null): string | null {
  if (!chat || chat.status !== 'in_progress' || chat.questionNumber < 1) return null;
  return `Question ${chat.questionNumber}${chat.questionCount ? ` of ${chat.questionCount}` : ''}`;
}

/** Milliseconds left, following the server's clock: the gap between deadline and serverNow, minus the time since it was received. */
export function remainingMs(chat: Pick<ChatInterview, 'deadline' | 'serverNow' | 'receivedAt'>, now = performance.now()): number {
  const gap = Date.parse(chat.deadline) - Date.parse(chat.serverNow);
  if (Number.isNaN(gap)) return 0;
  return Math.max(0, gap - (now - chat.receivedAt));
}

/** 9:05 style countdown text. */
export function formatClock(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

/** "12 min 5 s" style duration between two ISO times, or null when either is missing. */
export function formatDuration(from: string | null, to: string | null): string | null {
  if (!from || !to) return null;
  const ms = Date.parse(to) - Date.parse(from);
  if (Number.isNaN(ms) || ms < 0) return null;
  const totalSeconds = Math.round(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return minutes > 0 ? `${minutes} min ${seconds} s` : `${seconds} s`;
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return 'Not yet';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? 'Unknown' : date.toLocaleString();
}

export function formatTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' });
}

export const STATUS_LABELS: Record<InterviewStatus, string> = {
  in_progress: 'In progress',
  completed: 'Completed',
  timed_out: 'Time ran out',
  abandoned: 'Abandoned',
};

export const STATUS_VARIANTS: Record<InterviewStatus, 'info' | 'success' | 'warning' | 'neutral'> = {
  in_progress: 'info',
  completed: 'success',
  timed_out: 'warning',
  abandoned: 'neutral',
};

export interface TextSegment {
  text: string;
  highlighted: boolean;
}

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Splits an answer into plain and highlighted parts, highlighting the first place each quote appears (ignoring case and the
 * amount of white space, as the server does when it checks a quote). Quotes that are not found are simply not highlighted.
 */
export function highlightQuotes(text: string, quotes: string[]): TextSegment[] {
  const ranges: Array<[number, number]> = [];
  for (const quote of quotes) {
    const words = quote.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) continue;
    const match = new RegExp(words.map(escapeRegExp).join('\\s+'), 'i').exec(text);
    if (match) ranges.push([match.index, match.index + match[0].length]);
  }
  ranges.sort((a, b) => a[0] - b[0]);

  // Merge overlaps so nothing is highlighted twice.
  const merged: Array<[number, number]> = [];
  for (const range of ranges) {
    const previous = merged[merged.length - 1];
    if (previous && range[0] <= previous[1]) previous[1] = Math.max(previous[1], range[1]);
    else merged.push([range[0], range[1]]);
  }

  const segments: TextSegment[] = [];
  let cursor = 0;
  for (const [start, end] of merged) {
    if (start > cursor) segments.push({ text: text.slice(cursor, start), highlighted: false });
    segments.push({ text: text.slice(start, end), highlighted: true });
    cursor = end;
  }
  if (cursor < text.length) segments.push({ text: text.slice(cursor), highlighted: false });
  return segments.length > 0 ? segments : [{ text, highlighted: false }];
}

/** The review page of a submission's interviews, optionally with one interview selected. */
export function reviewPath(submissionId: string, interviewId?: string) {
  const base = `/admin/reviews/${encodeURIComponent(submissionId)}/interview`;
  return interviewId ? `${base}?interview=${encodeURIComponent(interviewId)}` : base;
}

/** The practice interview screen. */
export function practicePath(submissionId: string, interviewId: string) {
  return `${reviewPath(submissionId)}/practice/${encodeURIComponent(interviewId)}`;
}

/** The practice interview screen of an interview-only assessment (no submission). */
export function importedPracticePath(interviewId: string) {
  return `/admin/practice/${encodeURIComponent(interviewId)}`;
}

/** The review page of one interview-only interview. */
export function importedReviewPath(interviewId: string) {
  return `/admin/interviews/${encodeURIComponent(interviewId)}`;
}

/** A rubric item with the instructor's draft decision applied on top of the agent's finding. */
export interface ReviewedItem extends RubricSummaryItem {
  /** What counts now: the draft decision when there is one, otherwise the agent's finding. */
  current: boolean | null;
  /** The draft decision differs from the agent's finding. */
  isChanged: boolean;
  /** The instructor has decided this item (even if the decision agrees with the agent). */
  decided: boolean;
}

/** The items of one main question with the instructor's draft decisions for it (item id -> shown). */
export function reviewedItems(question: AdminMainQuestion, draft: Record<string, boolean> | undefined): ReviewedItem[] {
  return question.rubricSummary.map((item) => {
    const decision = draft && typeof draft[item.id] === 'boolean' ? draft[item.id] : null;
    const current = decision !== null ? decision : item.agentShown;
    return { ...item, current, decided: decision !== null, isChanged: decision !== null && decision !== item.agentShown };
  });
}

/** "Q1: r1 shown, r2 not shown, follow-up asked" or "Q2: all shown", from each item's final value (overrides applied). */
export function summarizeQuestion(question: AdminMainQuestion): string {
  const items = question.rubricSummary;
  const followUp = question.followUps.length > 0;
  const parts: string[] = [];
  if (items.length > 0 && items.every((item) => item.shown === true)) {
    parts.push('all shown');
  } else if (items.length === 0 || items.every((item) => item.shown === null)) {
    parts.push('not checked');
  } else {
    items.forEach((item) => parts.push(`${item.id} ${item.shown === null ? 'not checked' : item.shown ? 'shown' : 'not shown'}`));
  }
  if (followUp) parts.push('follow-up asked');
  return `Q${question.index}: ${parts.join(', ')}`;
}

/** "Walk me through the readings and ..." cut to a short single line. */
export function shortText(text: string, max = 80): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  return `${flat.slice(0, max - 1).trimEnd()}…`;
}

/** "Submitted on Mar 4, 2026, 3:12 PM EST (commit a1b2c3d)": the version of the code, in New York time. A date problem never throws: the raw ISO date is shown instead. */
export function codeVersionLabel(version: CodeVersion | null | undefined): string | null {
  if (!version) return null;
  let when = String(version.date);
  try {
    const formatted = new Intl.DateTimeFormat('en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      timeZone: 'America/New_York',
      timeZoneName: 'short',
    }).format(new Date(version.date));
    when = formatted;
  } catch {
    // keep the raw ISO date
  }
  return `Submitted on ${when} (commit ${version.hash})`;
}

/** When one answer was given and how long after its question was shown. null parts were not stored: nothing is guessed. */
export interface AnswerTiming {
  answeredAt: string | null;
  shownAt: string | null;
  ms: number | null;
}

/**
 * The time of every answer of an interview-only interview, from the stored turns. The student turns are matched to the answered steps in
 * order, and only when the text is the same (otherwise that answer has no time). A question was shown when the host turn before the answer
 * was written; the first question was shown when the clock started (`startedAt`), which is later than the turn when the questions were prepared first.
 * The key is `${question.index}:${position in the path}`.
 */
export function answerTimings(questions: A2Question[], turns: AdminRawTurn[], startedAt?: string | null): Map<string, AnswerTiming> {
  const timings = new Map<string, AnswerTiming>();
  const studentAt = turns.map((turn, i) => (turn.role === 'student' ? i : -1)).filter((i) => i >= 0);
  let next = 0;
  const same = (a: string, b: string) => a.trim() === b.trim();
  for (const question of questions) {
    question.path.forEach((step, position) => {
      if (step.studentAnswer === null || step.studentAnswer === undefined) return;
      const turnAt = studentAt[next];
      next += 1;
      const turn = turnAt === undefined ? undefined : turns[turnAt];
      if (!turn || !same(turn.text, step.studentAnswer) || !turn.createdAt || Number.isNaN(Date.parse(turn.createdAt))) {
        timings.set(`${question.index}:${position}`, { answeredAt: null, shownAt: null, ms: null });
        return;
      }
      let shownAt: string | null = null;
      for (let i = turnAt - 1; i >= 0; i -= 1) {
        if (turns[i].role === 'host') {
          shownAt = turns[i].createdAt || null;
          // the clock of an interview starts when it is opened, after its first question was written
          if (i === 0 && startedAt && Date.parse(startedAt) > Date.parse(shownAt ?? '')) shownAt = startedAt;
          break;
        }
      }
      const ms = shownAt && !Number.isNaN(Date.parse(shownAt)) ? Date.parse(turn.createdAt) - Date.parse(shownAt) : null;
      timings.set(`${question.index}:${position}`, { answeredAt: turn.createdAt, shownAt, ms: ms !== null && ms >= 0 ? ms : null });
    });
  }
  return timings;
}

/** "1 min 12 s" for a time taken, or null. */
export function formatTaken(ms: number | null): string | null {
  if (ms === null || ms < 0) return null;
  const totalSeconds = Math.round(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return minutes > 0 ? `${minutes} min ${seconds} s` : `${seconds} s`;
}

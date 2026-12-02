/**
 * The interview-only flow of the A2 pilot (prompt version host.a2), the case design. interview-service.js does the storage and the timing;
 * this file decides what happens after each answer.
 *
 * Per function (one logic main question, the same for every student, asked word for word from the plan):
 *   1. The answer is checked against the spec key: a plain comparison, the checker model only when that is not clear. An unclear answer gets
 *      "Can you give the exact result?" once (not a follow-up); if it is still unclear it is logged as unclear and counts as logic wrong.
 *   2. The case: logic result x the plan's codeRight. 1 right/right, 2 logic right/code wrong, 3 logic wrong/code right, 4 both wrong.
 *      codeRight null (no safe input ran) takes the case 4 path.
 *   3. Up to two follow-ups, exactly as the plan prepared them for that case. Each answer is checked by its kind and never gets a follow-up:
 *      code questions (what-if output, what-if state, predict on buggy code) against what their code does (the runtime result of the prepare
 *      step; the plan's answer when it could not be run), the step question (case 4: a mechanical step on the main question's input) against
 *      the spec, "why" and "what would you change, in words" (case 2) judged by the checker model. Unclear follow-up answers get no clarify.
 *      Every code follow-up needs the student's own code.
 *   3b. Every value answer (the main question, the clarify, what-if output, what-if state, predict on buggy code, the step question) also gets
 *      two flags, matchesSpec and matchesCode: does the value the student gave equal the spec's answer for the input, and what their code gives
 *      for it. 'yes', 'no' or 'no value'. They are information for the review page; right or wrong is still decided as above.
 *   3c. A follow-up the plan marks needs-manual (it could not be prepared for this student's code) is not skipped: the function's fixed backup
 *      question is asked in its place (B1 for the first such slot, B2 for the second, never the same one twice to one student). A backup is a
 *      C++ concept question with a fixed key (a2/assets/backups.json, kept equal to questions.json by a test), graded like any value answer
 *      (plain comparison, the reader as the fallback), flagged matchesKey, and no code is run. The plan does not hold the backups.
 *   4. An answer that only says the student does not know ("I don't know", "not sure", "no idea") gets the verdict "don't know": no clarify
 *      question, it counts as not right for the routing, and "don't know" is its label. An answer with no value that explains (the reader finds
 *      no final value in more than a few words) keeps the clarify question and carries the label "explained, no value" on its step.
 *   5. The function ends with a short label, e.g. "case 2 | why: right | line: wrong".
 * Compile-error and logic-only questions (no code to ask about) have no follow-ups and no clarify; their labels are "compile error: right|wrong"
 * and "no code: right|wrong".
 *
 * The interview record holds the importId, the plan WITHOUT the GitHub username (a2Plan) and the per-function log (a2Log).
 * Nothing here logs answers, questions, code or model replies.
 */
const engine = require('../agent/interview-engine');
const splitV6 = require('../agent/split-agent-v6');
const bedrock = require('../agent/bedrock-client');
const planConfig = require('../a2/plan-config');
const BACKUPS = require('../a2/assets/backups.json');
const { checkValue, checkMainAnswer, judgeExplanation, checkCraps, matchFlags, VERDICT } = require('../a2/check');
const { ValidationError } = require('../utils/errors');

const DONT_KNOW = 'dont_know';
const EXPLAINED_NO_VALUE = 'explained, no value';

const trimmed = (text) => String(text === null || text === undefined ? '' : text).trim();
const clone = (value) => JSON.parse(JSON.stringify(value));

/** True for an interview of the A2 pilot (the config says so, or the interview was started from an import). */
const isInterviewOnly = (meta) => !!(meta && (meta.interviewOnly === true || (meta.configSnapshot && meta.configSnapshot.interviewOnly === true)));

/** The assessment's interview setup must be an interview-only one. */
function assertInterviewOnlyAssessment(milestone) {
  const config = milestone && milestone.interview;
  if (!config || !config.enabled || config.interviewOnly !== true) throw new ValidationError('This assessment is not an interview-only assessment');
  return config;
}

/** The META item, the first host turn and the API result of a new interview-only interview. The prepare step fills in the rest. */
/** Which version of the code the interview is about: the commit used by the import (short hash, ISO date), or null when the record has none. */
function codeVersionOf(record) {
  if (!record || !record.commitHash || !record.commitDate) return null;
  return { hash: String(record.commitHash).slice(0, 7), date: record.commitDate };
}

function newImportedInterview({ interviewId, record, milestone, userId, isPractice, now, runLimits }) {
  const assessmentConfig = assertInterviewOnlyAssessment(milestone);
  const plan = planConfig.stripPlan(planConfig.planOf(record));
  const config = planConfig.buildConfig(assessmentConfig, plan);
  const first = engine.firstQuestion(config);
  const startedAt = new Date(now).toISOString();
  const models = splitV6.resolveSplitModels();
  const meta = {
    interviewId,
    // tied to the import, not to a submission: there is no submissionId, and the GitHub username is never stored
    importId: record.importId,
    codeVersion: codeVersionOf(record),
    interviewOnly: true,
    source: config.source,
    userId,
    milestoneId: milestone.milestoneId,
    status: 'in_progress',
    isPractice,
    startedAt,
    endedAt: null,
    endReason: null,
    deadline: null, // the clock starts when the interview is ready (see prepareImported)
    prepareStatus: 'preparing',
    modelId: bedrock.resolveModelId(),
    checkerModelId: models.checker,
    writerModelId: models.writer,
    promptVersion: planConfig.PROMPT_VERSION,
    runLimits,
    themeIndex: first.state.themeIndex,
    mainIndex: first.state.mainIndex,
    followUpCount: first.state.followUpCount,
    fallbackCount: 0,
    turnCount: 1,
    configSnapshot: config,
    a2Plan: plan,
    a2Log: planConfig.initialLog(plan),
  };
  const firstTurn = { role: 'host', text: first.question, themeId: first.themeId, kind: 'main', createdAt: startedAt, reason: 'first main question' };
  return {
    meta, firstTurn,
    result: {
      interviewId, question: first.question, deadline: null, timeLimitMinutes: config.timeLimitMinutes, questionCount: config.themes[0].mainQuestions.length,
      serverNow: startedAt, prepareStatus: 'preparing',
    },
  };
}

const sumUsage = (...parts) => parts.reduce((total, u) => (u ? {
  inputTokens: total.inputTokens + (u.inputTokens || 0), outputTokens: total.outputTokens + (u.outputTokens || 0), latencyMs: total.latencyMs + (u.latencyMs || 0),
} : total), { inputTokens: 0, outputTokens: 0, latencyMs: 0 });

/** The result words of the log: right, partly, wrong, unclear. */
const RESULT = Object.freeze({ [VERDICT.CORRECT]: 'right', [VERDICT.PARTLY]: 'partly', [VERDICT.WRONG]: 'wrong', [VERDICT.UNCLEAR]: 'unclear', [DONT_KNOW]: "don't know" });
const SHORT = Object.freeze({ whatIf: 'what-if', whatIfState: 'what-if state', predictBuggy: 'predict', debug: 'why', change: 'change', stepQuestion: 'step', backup: 'backup' });

const DONT_KNOW_PHRASE = /\b(?:i\s*(?:do\s*not|don'?t|dont)\s*know|(?:do\s*not|don'?t|dont)\s*know|no\s*(?:idea|clue)|(?:i\s*am|i'?m|im)?\s*not\s*(?:really\s*)?(?:sure|certain)|(?:i\s*am|i'?m|im)\s*unsure|unsure|dunno)\b/i;
const MAX_DONT_KNOW_WORDS = 8;
const wordsOf = (text) => String(text === null || text === undefined ? '' : text).split(/\s+/).filter(Boolean);

/**
 * An answer that only says the student does not know ("I don't know", "I'm not sure", "no idea", "not sure about the exact answer"): a short answer
 * with such a phrase and no value (no digit, quote, bracket). A value with a hedge is not this: it keeps the hedge rule of the value check.
 */
function saysDontKnow(answer) {
  const text = String(answer === null || answer === undefined ? '' : answer).replace(/[\u2018\u2019]/g, "'").replace(/(\w)'(\w)/g, '$1$2');
  if (/[\d"'`[\]{}]/.test(text)) return false;
  return DONT_KNOW_PHRASE.test(text.replace(/'/g, '')) && wordsOf(text).length <= MAX_DONT_KNOW_WORDS;
}


/** The case of a function: logic result x codeRight. codeRight null (nothing safe was run) takes the case 4 path. */
function routeCase(codeRight, logicRight) {
  if (codeRight === true) return logicRight ? 1 : 3;
  if (codeRight === false) return logicRight ? 2 : 4;
  return 4;
}

const CASE_MEANING = Object.freeze({
  1: 'right idea, right code',
  2: 'right idea, buggy code',
  3: 'wrong idea, right code',
  4: 'wrong idea, buggy code',
});

/** The final label of a function in the fixed short form. */
function labelOf(entry) {
  if (!entry.hasFollowUps) {
    // unclear stays unclear: it is never turned into wrong
    const word = (entry.path[0] && entry.path[0].result) || 'unclear';
    return entry.kind === 'logic' ? `no code: ${word}` : `compile error: ${word}`;
  }
  // the logic answer stayed unclear after "Can you give the exact result?" (it counts as wrong for the case, the label still says unclear)
  const clarify = entry.path.find((s) => s.step === 'clarify');
  const main = entry.path.find((s) => s.step === 'main');
  const dontKnow = RESULT[DONT_KNOW];
  const first = (main && main.result === dontKnow) || (clarify && clarify.result === dontKnow) ? ['main: ' + dontKnow] : (clarify && clarify.result === 'unclear' ? ['main: unclear'] : []);
  const parts = first.concat(entry.path.filter((s) => s.step === 'followUp1' || s.step === 'followUp2').map((s) => `${SHORT[s.type] || s.type}: ${s.skipped ? 'skipped' : s.result}`));
  return `case ${entry.case}${entry.clarified ? ' (clarified)' : ''} | ${parts.length ? parts.join(' | ') : 'no follow-ups'}`;
}

/** What a check says, as it is written on a step of the path. */
const written = (result) => ({
  result: RESULT[result.verdict], method: result.method, ...(result.decidedBy && { decidedBy: result.decidedBy }), ...(result.extraction && { extraction: result.extraction }), ...(result.systemError && { systemError: true }), modelUsed: result.modelUsed === true,
  ...(result.quote && { quote: result.quote }), ...(result.note && { note: result.note }),
});

/** Check the answer of the step that is open, by its kind. Returns the check result (verdict correct|partly|wrong|unclear). */
async function checkStep({ step, q, entry, code, converseFn, modelId, theirOutputOf }) {
  const answer = step.studentAnswer;
  if (step.kind === 'compile') return checkMainAnswer({ q, truth: null, answer, converseFn, modelId, code });
  if (step.type === 'logic') return checkValue({ kind: 'predict', expected: step.expected, question: q.text, answer, converseFn, modelId });
  if (step.type === 'stepQuestion') {
    if (step.compare === 'craps') return checkCraps({ expected: step.answerParts, answer });
    return checkValue({ kind: 'predict', expected: step.expected, question: step.text, answer, converseFn, modelId });
  }
  if (step.type === 'debug' || step.type === 'change') {
    const earlier = step.type === 'change' ? ((entry.path.find((s) => s.type === 'debug') || {}).studentAnswer || null) : null;
    return judgeExplanation({
      mode: step.type === 'change' ? 'fix' : 'why', question: step.text, code, input: step.input, theirOutput: theirOutputOf(step), specAnswer: step.specAnswer, earlier, answer, converseFn, modelId,
    });
  }
  // what-if output, what-if state and predict on buggy code: a value (for a what-if, "it stays the same" means the value before the change)
  return checkValue({ kind: 'predict', expected: step.expected, question: step.text, answer, converseFn, modelId, before: step.before === undefined ? null : step.before, asked: [step.expression].filter(Boolean) });
}

const VALUE_STEPS = new Set(['logic', 'whatIf', 'whatIfState', 'predictBuggy', 'stepQuestion', 'backup']);
const codeValueOf = (theirCode) => (theirCode && theirCode.status === 'ok' && theirCode.output !== null && theirCode.output !== undefined ? String(theirCode.output) : null);

/**
 * The two match flags of a value answer ({ matchesSpec, matchesCode }, each 'yes' | 'no' | 'no value'; a flag with nothing to compare with is left
 * out), or {} for an answer that is not a value (a compile error, an explanation). The spec's answer and their code's result come from the plan.
 */
async function flagsOf({ step, q, checked, converseFn, modelId }) {
  if (step.kind === 'compile' || !VALUE_STEPS.has(step.type)) return { flags: {} };
  if (step.type === 'backup') {
    // one flag, against the key; there is no spec answer for the input and no code of theirs to compare with
    const found = await matchFlags({ answer: step.studentAnswer, checked, targets: { spec: step.expected, code: null }, question: step.text, converseFn, modelId });
    return { flags: found.flags.matchesSpec ? { matchesKey: found.flags.matchesSpec } : {}, usage: found.usage };
  }
  if (step.type === 'stepQuestion' && step.compare === 'craps') {
    const said = checked.verdict === DONT_KNOW || checked.verdict === VERDICT.UNCLEAR ? 'no value' : checked.verdict === VERDICT.CORRECT ? 'yes' : 'no';
    return { flags: { matchesSpec: said } };
  }
  const targets = {
    logic: { spec: step.expected, code: q.codeComparable === false ? null : codeValueOf(q.theirCode) },
    whatIf: { spec: step.specAnswer, code: step.expected },
    predictBuggy: { spec: step.specAnswer, code: step.expected },
    whatIfState: { spec: null, code: step.expected },
    stepQuestion: { spec: step.expected, code: null },
  }[step.type];
  return matchFlags({
    answer: step.studentAnswer, checked, targets, question: step.type === 'logic' ? q.text : step.text, converseFn, modelId,
    before: step.before === undefined ? null : step.before, asked: [step.expression].filter(Boolean),
  });
}

/**
 * The step after one student answer.
 * @param {{ meta: object, turns: object[], answer: string, code: string, converseFn?: Function }} input  `turns` end with the student's answer
 * @returns {Promise<{ action: 'follow_up'|'next_main'|'end', question: string, kind: 'main'|'follow_up'|null, reason: string, log: object[],
 *   state: object, hostFields: object, usage: object }>}
 */
async function answerStep({ meta, turns, answer, code, converseFn = bedrock.converse }) {
  const plan = meta.a2Plan;
  const asked = planConfig.askable(plan);
  const index = meta.mainIndex;
  const q = asked[index];
  const log = clone(meta.a2Log || []);
  const entry = log[index];
  const step = entry && entry.path[entry.path.length - 1];
  if (!q || !entry || !step || step.studentAnswer !== null || step.skipped) throw new ValidationError('This interview is in an inconsistent state');
  const models = { checker: meta.checkerModelId || splitV6.resolveSplitModels().checker };
  let usage = sumUsage();

  step.studentAnswer = trimmed(answer);
  const theirOutputOf = (s) => s.theirOutput;
  const checked = saysDontKnow(step.studentAnswer)
    ? { verdict: DONT_KNOW, method: 'compare', decidedBy: 'dont-know', modelUsed: false, note: 'the answer says the student does not know' }
    : await checkStep({ step, q, entry, code, converseFn, modelId: models.checker, theirOutputOf });
  usage = sumUsage(usage, checked.usage);
  Object.assign(step, written(checked));
  const matched = await flagsOf({ step, q, checked, converseFn, modelId: models.checker });
  Object.assign(step, matched.flags);
  usage = sumUsage(usage, matched.usage);
  // the reader found no final value in an answer that explains: the clarify question stays as it is, the step says what happened
  if (checked.extraction && checked.decidedBy === 'extracted' && checked.extraction.value === null && wordsOf(step.studentAnswer).length > MAX_DONT_KNOW_WORDS / 2) step.label = EXPLAINED_NO_VALUE;

  const state = (over = {}) => ({ themeIndex: 0, mainIndex: index, followUpCount: Math.max(0, entry.path.length - 1), fallbackCount: meta.fallbackCount || 0, ...over });
  const askStep = (next, reason, hostFields = {}) => {
    // a string or list-of-strings answer gets the line about quotes under the question; the step keeps its text and stores the line shown
    const hint = planConfig.hintFor(plan, { expected: next.expected, fn: q.function, type: next.type });
    if (hint) next.hint = hint;
    entry.path.push(next);
    return { action: engine.ACTIONS.FOLLOW_UP, question: planConfig.shownWith(next.text, hint), kind: 'follow_up', reason, log, usage, hostFields, state: state({ followUpCount: entry.path.length - 1 }) };
  };

  /** The function is over: its label, then the next function's main question or the end. */
  const finish = (reason) => {
    entry.label = labelOf(entry);
    entry.done = true;
    const next = index + 1;
    if (next < asked.length) {
      log[next].path = [planConfig.mainStep(asked[next], plan)];
      return { action: engine.ACTIONS.NEXT_MAIN, question: planConfig.shownMain(plan, asked[next]), kind: 'main', reason: `${reason}; label: ${entry.label}`, log, usage, hostFields: {}, state: { themeIndex: 0, mainIndex: next, followUpCount: 0, fallbackCount: meta.fallbackCount || 0 } };
    }
    return { action: engine.ACTIONS.END, question: '', kind: null, reason: `${reason}; label: ${entry.label}; ended`, log, usage, hostFields: {}, state: state() };
  };

  /** The follow-up `n` (1 or 2) of the case, as the plan prepared it; follow-up 1 that is not available hands over to follow-up 2. */
  const askNext = async (n) => {
    const co = q.cases[`case${entry.case}`];
    // the next backup of this function that this student has not been asked yet
    const nextBackup = () => {
      const asked = new Set(log.filter((e) => e.function === q.function).flatMap((e) => e.path).filter((s) => s.type === 'backup').map((s) => s.backupId));
      return (BACKUPS[q.function] || []).find((b) => !asked.has(b.id)) || null;
    };
    for (let k = n; k <= 2; k += 1) {
      const f = co && co.available ? co[`followUp${k}`] : null;
      if (f && f.unavailable && f.needsManual) {
        const backup = nextBackup();
        if (backup) {
          return askStep({
            step: `followUp${k}`, kind: 'concept', type: 'backup', backupId: backup.id, text: backup.question, expected: backup.key, expectedSource: 'key', studentAnswer: null, result: null,
          }, `case ${entry.case}: follow-up ${k} needs manual, asked backup ${backup.id}`);
        }
      }
      if (!f || f.unavailable) continue;
      const base = { step: `followUp${k}`, type: f.type, studentAnswer: null, result: null };
      const truth = entry.truth[`case${entry.case}.followUp${k}`];
      const codeExpected = () => {
        const fromRun = truth && truth.answer !== undefined && truth.answer !== null;
        return { expected: fromRun ? truth.answer : f.answer, expectedSource: fromRun && truth.source === 'runtime' ? 'code' : 'code (plan)', ...(truth && truth.mismatch ? { mismatch: truth.mismatch } : {}), ...(!truth ? { mismatch: { kind: 'runtime_unavailable', plan: f.answer, runtime: null } } : {}) };
      };
      const withCode = f.theirCode ? { theirCode: f.theirCode } : {};
      if (f.type === 'whatIf' || f.type === 'whatIfState' || f.type === 'predictBuggy') {
        const before = f.type === 'whatIf' ? f.theirOutputBeforeTheChange : f.type === 'whatIfState' ? f.valueBeforeTheChange : undefined;
        return askStep({
          ...base, kind: 'code', text: f.text, ...codeExpected(), ...(before !== undefined && before !== null && { before }), ...(f.type === 'whatIfState' && { expression: f.expression }),
          ...(f.specAnswer !== undefined && f.specAnswer !== null && { specAnswer: f.specAnswer }), ...withCode,
        }, `case ${entry.case}: asked follow-up ${k} (${f.type})`);
      }
      if (f.type === 'stepQuestion') {
        return askStep({
          ...base, kind: 'logic', text: f.text, expected: f.answerKey, expectedSource: 'spec', compare: f.compare || 'value', ...(f.answerParts && { answerParts: f.answerParts }), ...withCode,
        }, `case ${entry.case}: asked follow-up ${k} (step question)`);
      }
      if (f.type === 'debug') {
        const output = truth && truth.answer !== undefined && truth.answer !== null ? truth.answer : f.theirOutput;
        return askStep({
          ...base, kind: 'code', text: f.text, expected: `the cause of the difference between ${output} and ${f.specAnswer}`, expectedSource: 'model',
          input: f.input.display, theirOutput: output, specAnswer: f.specAnswer, ...withCode, ...(truth && truth.mismatch ? { mismatch: truth.mismatch } : {}),
        }, 'case 2: asked follow-up 1 (why)');
      }
      if (f.type === 'change') {
        const why = entry.path.find((s) => s.type === 'debug') || {};
        return askStep({
          ...base, kind: 'code', text: f.text, expected: 'a change to their function, explained in words, that makes it give the spec answer', expectedSource: 'model',
          input: why.input, theirOutput: why.theirOutput, specAnswer: why.specAnswer,
        }, 'case 2: asked follow-up 2 (what would you change)');
      }
    }
    return finish(`case ${entry.case}: no more follow-ups`);
  };

  // ---- the main question and the clarify ---------------------------------------------------------------------------------------
  if (step.step === 'main' || step.step === 'clarify') {
    if (!entry.hasFollowUps) return finish(step.kind === 'compile' ? 'compile-error question answered' : 'logic-only question answered (no code to ask about)');
    if (checked.verdict === VERDICT.UNCLEAR && step.step === 'main') {
      entry.clarified = true;
      return askStep({ step: 'clarify', kind: 'logic', type: 'logic', text: q.clarify, expected: q.answerKey, expectedSource: 'spec', ...(q.theirCode ? { theirCode: q.theirCode } : {}), studentAnswer: null, result: null }, 'check: unclear; asked to give the exact result (not a follow-up)', { clarify: true });
    }
    entry.logicRight = checked.verdict === VERDICT.CORRECT;
    entry.case = routeCase(entry.codeRight, entry.logicRight);
    entry.caseMeaning = CASE_MEANING[entry.case];
    if (entry.codeRight === null) entry.caseNote = 'their code is unknown (no safe input ran): case 4 path';
    return askNext(1);
  }
  if (step.step === 'followUp1') return askNext(2);
  return finish(`case ${entry.case}: follow-ups done`);
}

/** The log with the runtime truth of the prepare step filled in (runPlan's result, one entry per asked question). */
function applyRuntime(log, results) {
  return log.map((entry, i) => (results[i] ? { ...entry, truth: results[i].truth } : entry));
}

/** The number of mismatch flags in a log (the runtime differed from the plan, or nothing could be run). */
const mismatchCount = (results) => results.reduce((n, r) => n + Object.values(r.truth || {}).filter((t) => t.mismatch).length, 0);

/** For the scripted run only: put a freshly started interview at one function (its main question is asked next). */
function positionAt(meta, index) {
  const asked = planConfig.askable(meta.a2Plan);
  meta.mainIndex = index;
  meta.followUpCount = 0;
  meta.a2Log.forEach((entry, i) => { if (i >= index) entry.path = i === index ? [planConfig.mainStep(asked[i], meta.a2Plan)] : []; });
  return planConfig.shownMain(meta.a2Plan, asked[index]);
}

/** The last step the student answered, from the per-function log: { question, function, step, type } or null when nothing was answered. */
function lastAnsweredStep(a2Log) {
  let last = null;
  for (const q of Array.isArray(a2Log) ? a2Log : []) {
    for (const step of q.path || []) {
      if (step.studentAnswer !== null && step.studentAnswer !== undefined) last = { question: q.index, function: q.function, step: step.step, type: step.type };
    }
  }
  return last;
}

/** What is stored on an interview-only interview that ended without a finish (the student left, or the time ran out): the flag, when, and where. */
function abandonFields(meta, now) {
  return { abandoned: true, abandonedAt: new Date(now).toISOString(), lastAnsweredStep: lastAnsweredStep(meta.a2Log) };
}

module.exports = { saysDontKnow, DONT_KNOW, EXPLAINED_NO_VALUE, codeVersionOf, lastAnsweredStep, abandonFields, isInterviewOnly, assertInterviewOnlyAssessment, newImportedInterview, answerStep, applyRuntime, mismatchCount, labelOf, routeCase, positionAt, CASE_MEANING, RESULT };

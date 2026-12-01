// The rules that decide WHICH question each student gets (pure functions; no runs). Plan version 4, the case design:
//   - the MAIN question of a function is a logic question, the same for every student (questions.json functions[fn].main)
//   - mode replaces a function ONLY when that function is completely missing (no definition) and takes its place
//   - a function that exists but does not compile gets a compile-error question instead of its logic question (no follow-ups)
//   - an error outside the functions replaces the question of the first function that has a logic question (no follow-ups)
//   - when nothing compiles, the first function gets a compile-error question (its own first compiler error, or the outside error);
//     the other two keep their logic main questions with no follow-ups (there is no code to ask about)
//   - there is no rotation any more: every follow-up needs the student's own code (what-if output, what-if state, predict on buggy code)
const { PRIMARY } = require('./common');

const PLANNABLE = new Set(['ok', 'file_does_not_compile', 'nothing_compiles']);

/** What state one function is in: 'missing' (no definition), 'compiles' or 'compileError'. */
function functionState(record, fn) {
  const f = record.functions && record.functions[fn];
  if (!f || f.present === false) return 'missing';
  if (record.status === 'ok') return 'compiles';
  return f.compilesAlone ? 'compiles' : 'compileError';
}

/**
 * @param {{ record: object }} args
 * @returns {{ noPlan?: string, slots: Array<{ slot: string, function: string, kind: string, replaces?: string,
 *   replacedFunction?: string, line?: number, message?: string, followUps: boolean, reason?: string }>, notes: string[] }}
 *   kind: logic | compileError | compileErrorOutside | unaskable.
 *   followUps is false when no follow-up can be asked (compile errors, and no code to ask about).
 */
function decideSlots({ record }) {
  if (!PLANNABLE.has(record.status)) return { noPlan: `status ${record.status}: there is no code to ask about`, slots: [], notes: [] };
  const notes = [];
  const slots = [];
  for (const fn of PRIMARY) {
    if (record.status === 'nothing_compiles') {
      const first = fn === PRIMARY[0];
      const e = record.functions && record.functions[fn] && record.functions[fn].firstError;
      if (first && e && e.line) slots.push({ slot: fn, function: fn, kind: 'compileError', line: e.line, message: e.message, followUps: false });
      else if (first && record.outsideFunctionsError && record.outsideFunctionsError.line) slots.push({ slot: fn, function: fn, kind: 'compileErrorOutside', replacedFunction: fn, line: record.outsideFunctionsError.line, message: record.outsideFunctionsError.message, followUps: false });
      else slots.push({ slot: fn, function: fn, kind: 'logic', followUps: false, reason: first ? 'no interview function compiles and there is no error line to point to' : 'no interview function compiles: logic question only' });
      continue;
    }
    let target = fn;
    let replaces;
    if (functionState(record, fn) === 'missing') {
      // mode replaces a completely missing function
      target = 'mode';
      replaces = fn;
      notes.push(`${fn} is missing: mode replaces it`);
    }
    const state = functionState(record, target);
    if (state === 'missing') slots.push({ slot: fn, function: target, kind: 'unaskable', replaces, followUps: false, reason: `${fn} is missing and so is mode: no question for this slot` });
    else if (state === 'compileError') {
      const e = record.functions[target].firstError;
      if (e && e.line) slots.push({ slot: fn, function: target, kind: 'compileError', replaces, line: e.line, message: e.message, followUps: false });
      else slots.push({ slot: fn, function: target, kind: 'logic', replaces, followUps: false, reason: `${target} does not compile but the compiler gave no line to point to${e ? ` (${e.message})` : ''}` });
    } else slots.push({ slot: fn, function: target, kind: 'logic', replaces, followUps: true });
  }
  // an error outside the functions: the compile-error question replaces the first logic question
  const outside = record.outsideFunctionsError;
  if (outside && outside.line && record.status === 'file_does_not_compile') {
    const first = slots.find((s) => s.kind === 'logic');
    if (first) {
      notes.push(`an error outside the functions (line ${outside.line}) replaces the ${first.function} question`);
      Object.assign(first, { kind: 'compileErrorOutside', replacedFunction: first.function, line: outside.line, message: outside.message, followUps: false });
    } else notes.push('an error outside the functions, but every slot already has a compile-error or no question: not added');
  }
  return { slots, notes };
}

const ordinal = (k) => `${k}${k % 100 >= 11 && k % 100 <= 13 ? 'th' : { 1: 'st', 2: 'nd', 3: 'rd' }[k % 10] || 'th'}`;
const fill = (text, values) => Object.entries(values).reduce((t, [k, v]) => t.split(`{${k}}`).join(String(v)), text);

/** The question text exactly as the student sees it. */
function renderQuestion(questions, kind, v) {
  const f = v.function ? questions.functions[v.function] : null;
  switch (kind) {
    case 'main': return f.main.question;
    case 'small': return f.small.question;
    case 'predictBuggy': return `${fill(f.predict.question, { input: v.display })} ${questions.caseTemplates.predictBuggy}`;
    case 'whatIfState': return fill(questions.caseTemplates.whatIfState, { line: v.line, function: v.function, oldLine: v.oldLine, newLine: v.newLine, breakpoint: v.breakpoint, input: v.display, kth: ordinal(v.k), expression: v.expression });
    case 'whatIf': return fill(questions.caseTemplates.whatIf, { line: v.line, function: v.function, oldLine: v.oldLine, newLine: v.newLine, tail: fill(f.whatIfTail, { input: v.display }) });
    case 'debug': return fill(questions.caseTemplates.debug, { function: v.function, output: v.output, input: v.display, spec: v.spec });
    case 'change': return questions.caseTemplates.change;
    case 'compileError': return fill(questions.compileErrorQuestion, { function: v.function, line: v.line });
    case 'compileErrorOutside': return fill(questions.compileErrorOutsideQuestion, { line: v.line });
    default: throw new Error(`unknown question kind ${kind}`);
  }
}

module.exports = { PLANNABLE, functionState, decideSlots, renderQuestion, ordinal, fill };

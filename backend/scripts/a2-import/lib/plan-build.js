// Building one student's interview plan, version 5 (the case design; every follow-up needs the student's own code). Per function the plan holds:
//   - the MAIN question (logic, the same for every student) with its key
//   - codeRight: the student's code gives the spec answer on every safe candidate input of the import record
//   - every case branch, prepared and ready to be shown:
//       case 1 (logic right, code right): follow-up 1 = what-if output, follow-up 2 = what-if state on a different line
//       case 2 (logic right, code wrong): follow-up 1 = debug (their output and the spec answer), follow-up 2 = "what would you change" (in words)
//       case 3 (logic wrong, code right): follow-up 1 = what-if output on the main input, follow-up 2 = what-if state on a different line
//       case 4 (logic wrong, code wrong): follow-up 1 = the step question (a mechanical step on the main input, worked out from the spec), follow-up 2 = predict on their buggy code
//     Every question that has an input also carries what their code gives on it (theirCode: output, or crashed / timed out, and the spec's answer), from the
//     import's own run, so the review page and the two match flags need no new run.
//     When only one usable change exists, follow-up 2 is the what-if state of the same change. When none exists the follow-up is marked
//     "needs manual" (needsManual: true); it is never replaced by a question the spec alone could answer.
//   - the unclear-answer line
// Everything about their code is worked out here, by running it in Docker (the sanitizer results come from the import record).
const { selectInput, unusable } = require('../../eval/a2/selection');
const { decideSlots, renderQuestion } = require('./plan-rules');
const { programFactory } = require('./program');
const { findChanges } = require('./what-if');
const { findState } = require('./what-if-state');
const { stepQuestion } = require('./step-question');

const MAX_WHATIF_INPUTS = 4;
const MAX_CHANGES = 3;

/**
 * @param {object} args
 * @param {object} args.record     the import record
 * @param {string} args.code       the student's functions.cpp (as stored)
 * @param {string|null} args.studentHeader
 * @param {{ officialHeader: string, driver: string, questions: object }} args.assets
 * @param {{ inputs: object }} args.reference   result of computeReference (spec answers per input)
 * @param {{ runPlain: Function, runInputs: Function }} args.docker
 */
async function buildPlan({ record, code, studentHeader, assets, reference, docker }) {
  const { questions, driver, officialHeader } = assets;
  const decided = decideSlots({ record });
  const plan = { version: 5, importId: record.importId, githubUsername: record.githubUsername, status: record.status, notes: [...decided.notes], log: [], questions: [], referenceAnswers: {}, ...(questions.valueHint ? { valueHint: questions.valueHint } : {}) };
  if (decided.noPlan) { plan.noPlan = decided.noPlan; return plan; }
  const factory = programFactory({ record, code, studentHeader, officialHeader });
  const log = (text) => plan.log.push(text);

  // ---- the inputs and what the import found out about them -------------------------------------------------------------------------
  const refInputs = (fn) => Object.entries(reference.inputs).filter(([, v]) => v.function === fn).map(([cmd, v]) => ({ cmd, ...v }));
  const entryOf = (fn, cmd) => (record.inputs || []).find((i) => i.function === fn && i.cmd === cmd) || null;
  const outputOf = (fn, cmd) => { const e = entryOf(fn, cmd); return e && e.output !== null && e.output !== undefined ? String(e.output).trim() : null; };
  /** Safe = the import ran it under the sanitizers and the plain build without a problem, and the spec defines it. */
  const safe = (fn, input) => { const e = entryOf(fn, input.cmd); return Boolean(e) && !e.excludeFromQuestions && !e.unclearSpec && !unusable(fn, input) && outputOf(fn, input.cmd) !== null; };
  const remember = (input) => { if (input) plan.referenceAnswers[input.cmd] = { function: input.function, display: input.display, spec: input.spec, refStops: input.refStops }; };

  /** codeRight: the spec answer on every safe candidate input. null when no input is safe. */
  function codeRightOf(fn) {
    const inputs = refInputs(fn).filter((i) => safe(fn, i));
    if (inputs.length === 0) return { value: null, checked: 0, failing: [] };
    const failing = inputs.filter((i) => !entryOf(fn, i.cmd).matchesSpec).map((i) => i.cmd);
    return { value: failing.length === 0, checked: inputs.length, failing };
  }
  /** What their code gives on an input, from the import's run: { input, output, status: 'ok'|'crashed'|'timed out', spec }, or null when the import did not run it. */
  const codeRun = (fn, input) => {
    const e = entryOf(fn, input.cmd);
    if (!e) return null;
    const ref = refInputs(fn).find((i) => i.cmd === input.cmd);
    const status = e.plainStatus === undefined || e.plainStatus === 'ok' ? 'ok' : e.plainStatus === 'time_limit' ? 'timed out' : 'crashed';
    return { input: input.display, output: status === 'ok' && e.output !== null && e.output !== undefined ? String(e.output).trim() : null, status, ...(ref ? { spec: ref.spec } : {}) };
  };
  /** The inputs a follow-up may use: standard and edge (target) inputs that are safe. Never the main input. */
  const poolOf = (fn) => refInputs(fn).filter((i) => (i.group === 'standard' || i.group === 'target') && safe(fn, i));
  /** The inputs in the order the what-if questions try them: the edge inputs of questions.json first (empty pieces, even and odd length, the point branch). */
  const edgeFirst = (fn, list) => {
    const order = (questions.followUpInputs && questions.followUpInputs[fn]) || [];
    const rank = (i) => { const at = order.indexOf(i.cmd); return at < 0 ? order.length : at; };
    return list.map((input, at) => ({ input, at })).sort((a, b) => rank(a.input) - rank(b.input) || a.at - b.at).map((x) => x.input);
  };

  const manual = (fn, caseNo, n, type, reason) => {
    log(`${fn}: case ${caseNo} follow-up ${n} (${type}) needs manual: ${reason}`);
    return { type, unavailable: reason, needsManual: true };
  };

  // ---- one function ----------------------------------------------------------------------------------------------------------------
  async function buildCases(fn, right) {
    const f = questions.functions[fn];
    const pool = edgeFirst(fn, poolOf(fn));
    const mainRef = refInputs(fn).find((i) => i.cmd === f.main.input.cmd);
    if (mainRef) remember(mainRef);
    const mainSafe = Boolean(mainRef) && safe(fn, mainRef);
    const cases = {};
    const stateCache = new Map(); // the runs of their code as it is, shared by the state questions of this function

    // cases 1 and 3 (their code is right): the changes of their code, found once. Case 1 asks on the edge inputs, case 3 on the main input.
    let found = null;
    if (right.value === true) {
      const parts = factory(fn);
      const inputs = [...(mainSafe ? [mainRef] : []), ...pool.slice(0, MAX_WHATIF_INPUTS)].map((i) => ({ cmd: i.cmd, display: i.display, spec: i.spec, output: outputOf(fn, i.cmd) }));
      found = parts.error ? { changes: [], reason: parts.error, parts } : { ...(await findChanges({ docker, parts, driver, code, fn, inputs, limit: MAX_CHANGES, must: mainSafe ? [mainRef.cmd] : [], window: docker.size || 1 })), parts };
    }
    const poolCmds = pool.slice(0, MAX_WHATIF_INPUTS).map((i) => i.cmd);
    const mainCmds = mainSafe ? [mainRef.cmd] : [];

    /** The what-if output question of one change on the first input of `group` where it changes the output. */
    const whatIfOutput = (change, outcome) => {
      const { edit } = change;
      const { input } = outcome;
      remember(refInputs(fn).find((i) => i.cmd === input.cmd));
      return {
        type: 'whatIf', input: { cmd: input.cmd, display: input.display },
        line: edit.line, oldLine: edit.oldLine, newLine: edit.newLine, find: edit.find, replace: edit.replace,
        text: renderQuestion(questions, 'whatIf', { function: fn, line: edit.line, oldLine: edit.oldLine, newLine: edit.newLine, display: input.display }),
        answer: outcome.output, answerType: 'code', theirOutputBeforeTheChange: input.output,
        specAnswer: input.spec, theirCode: codeRun(fn, input),
      };
    };

    /** The what-if state question: the first change (in order) for which a breakpoint line and a variable that carries state is found. */
    const whatIfState = async (changes, group) => {
      const reasons = [];
      for (const change of changes) {
        const usable = group.map((cmd) => change.outcomes.find((o) => o.clean && o.input.cmd === cmd)).filter(Boolean);
        const state = await findState({ docker, parts: found.parts, driver, code, fn, cache: stateCache, edit: change.edit, inputs: usable.map((o) => ({ cmd: o.input.cmd, display: o.input.display, output: o.output, theirOutput: o.input.output })) });
        if (!state.ok) { reasons.push(`line ${change.edit.line}: ${state.reason}`); continue; }
        const { edit } = change;
        const shown = state.input;
        remember(refInputs(fn).find((i) => i.cmd === shown.cmd));
        return {
          ok: true, change,
          followUp: {
            type: 'whatIfState', input: { cmd: shown.cmd, display: shown.display },
            line: edit.line, oldLine: edit.oldLine, newLine: edit.newLine, find: edit.find, replace: edit.replace,
            breakpoint: state.line, expression: state.expression, label: state.label, k: state.k, totalStops: state.totalStops,
            text: renderQuestion(questions, 'whatIfState', { function: fn, line: edit.line, oldLine: edit.oldLine, newLine: edit.newLine, breakpoint: state.line, display: shown.display, k: state.k, expression: state.expression }),
            answer: state.answer, answerType: 'code', valueBeforeTheChange: state.valueBeforeTheChange, theirCode: codeRun(fn, shown),
          },
        };
      }
      return { ok: false, reason: reasons.length ? reasons.join('; ') : 'no usable change' };
    };

    /** The two follow-ups of case 1 or 3: what-if output on the inputs of `group`, then what-if state (a different line when there is one, else the same change). */
    const whatIfPair = async (caseNo, group, stateGroup) => {
      const diffOf = (change) => group.map((cmd) => change.outcomes.find((o) => o.differs && o.input.cmd === cmd)).find(Boolean);
      const withDiff = found.changes.filter((c) => diffOf(c));
      if (withDiff.length === 0) {
        const why = found.changes.length ? 'no change alters the output on the input this case asks on' : found.reason;
        return { available: true, followUp1: manual(fn, caseNo, 1, 'whatIf', why), followUp2: manual(fn, caseNo, 2, 'whatIfState', why) };
      }
      const first = withDiff[0];
      const followUp1 = whatIfOutput(first, diffOf(first));
      const state = await whatIfState([...found.changes.filter((c) => c !== first), first], stateGroup);
      let followUp2;
      if (state.ok) {
        followUp2 = { ...state.followUp, ...(state.change === first ? { sameChangeAsFollowUp1: true } : {}) };
        if (state.change === first) log(`${fn}: case ${caseNo} follow-up 2 uses the same change as follow-up 1 (no other usable change gives a state question)`);
      } else followUp2 = manual(fn, caseNo, 2, 'whatIfState', state.reason);
      return { available: true, followUp1, followUp2 };
    };

    if (right.value === true) {
      cases.case1 = await whatIfPair(1, poolCmds, [...poolCmds, ...mainCmds]);
      cases.case3 = mainSafe
        ? await whatIfPair(3, mainCmds, [...mainCmds, ...poolCmds])
        : { available: true, followUp1: manual(fn, 3, 1, 'whatIf', 'the main input did not run cleanly'), followUp2: manual(fn, 3, 2, 'whatIfState', 'the main input did not run cleanly') };
    } else {
      const why = right.value === false ? 'their code is wrong for this function (cases 2 and 4 apply)' : 'no safe input was run: nothing is known about their code';
      cases.case1 = { available: false, reason: why };
      cases.case3 = { available: false, reason: why };
    }

    // cases 2 and 4 (their code is wrong or unknown). The targeting rules of selection.js first (a target input where the output differs), then any safe input that differs.
    if (right.value !== true) {
      const all = refInputs(fn).filter((i) => safe(fn, i));
      const runs = new Map(all.map((i) => [i.cmd, { status: 'accepted', stdout: outputOf(fn, i.cmd) }]));
      const sel = selectInput({ fn, standardInputs: all.filter((i) => i.group === 'standard'), targetInputs: all.filter((i) => i.group === 'target'), runs });
      const differs = (i) => outputOf(fn, i.cmd) !== String(i.spec).trim();
      const input = sel.targeted ? sel.input : [...all.filter((i) => i.group === 'standard'), ...all.filter((i) => i.group === 'main')].find(differs);
      // follow-up 1 of case 4: a step on the main input, worked out from the input and the assignment's rules, never from their code
      const step = stepQuestion(questions, fn);
      const stepFollowUp = step.ok
        ? { type: 'stepQuestion', input: step.input, text: step.text, answerKey: step.answerKey, answerType: 'logic', compare: step.compare, ...(step.answerParts ? { answerParts: step.answerParts } : {}), theirCode: codeRun(fn, step.input) }
        : manual(fn, 4, 1, 'stepQuestion', step.reason);
      if (input) {
        remember(input);
        const output = outputOf(fn, input.cmd);
        cases.case2 = {
          available: true,
          followUp1: { type: 'debug', input: { cmd: input.cmd, display: input.display }, theirOutput: output, specAnswer: input.spec, answerType: 'code', theirCode: codeRun(fn, input), text: renderQuestion(questions, 'debug', { function: fn, output, display: input.display, spec: input.spec }), targeted: Boolean(sel.targeted), ...(sel.bug ? { bug: sel.bug } : {}) },
          followUp2: { type: 'change', text: renderQuestion(questions, 'change', {}), answerType: 'code' },
        };
        cases.case4 = {
          available: true,
          followUp1: stepFollowUp,
          followUp2: { type: 'predictBuggy', input: { cmd: input.cmd, display: input.display }, text: renderQuestion(questions, 'predictBuggy', { function: fn, display: input.display }), answer: output, specAnswer: input.spec, answerType: 'code', theirCode: codeRun(fn, input) },
        };
      } else {
        const why = right.value === null ? 'no safe input was run: nothing is known about where their code differs from the spec' : 'their code is wrong, but no safe input shows it (every input where it differs crashes or triggers a sanitizer)';
        cases.case2 = { available: false, reason: 'their code is wrong, but no safe input shows it (every input where it differs crashes or triggers a sanitizer)' };
        cases.case4 = { available: true, followUp1: stepFollowUp, followUp2: manual(fn, 4, 2, 'predictBuggy', why) };
      }
    } else {
      cases.case2 = { available: false, reason: 'their code is right for this function (cases 1 and 3 apply)' };
      cases.case4 = { available: false, reason: 'their code is right for this function (cases 1 and 3 apply)' };
    }
    return cases;
  }

  const lines = String(code).split('\n');
  const lineText = (n) => (n && lines[n - 1] !== undefined ? lines[n - 1].trim() : null);
  const out = [];
  for (const slot of decided.slots) {
    const fn = slot.function;
    const base = { slot: slot.slot, function: fn, ...(slot.replaces ? { replaces: slot.replaces } : {}) };
    if (slot.kind === 'unaskable') { out.push({ ...base, kind: 'unaskable', reason: slot.reason }); log(slot.reason); continue; }
    if (slot.kind === 'compileError' || slot.kind === 'compileErrorOutside') {
      const outside = slot.kind === 'compileErrorOutside';
      out.push({
        ...base, kind: slot.kind, ...(outside ? { replacedFunction: slot.replacedFunction } : {}),
        text: renderQuestion(questions, slot.kind, { function: fn, line: slot.line }), line: slot.line, lineText: lineText(slot.line), answerKey: slot.message, answerType: 'compile', cases: null, followUps: false,
        note: 'no follow-ups for a compile-error question',
      });
      continue;
    }
    const f = questions.functions[fn];
    const right = slot.followUps ? codeRightOf(fn) : { value: null, checked: 0, failing: [] };
    const q = {
      ...base, kind: 'logic', text: renderQuestion(questions, 'main', { function: fn }), answerKey: f.main.key, answerType: 'logic',
      mainInput: { cmd: f.main.input.cmd, display: f.main.input.display }, clarify: questions.clarify,
      // what their code gives on the main input, and whether that value can be compared with the answer (not for "how many swaps")
      codeComparable: f.main.codeComparable !== false, ...(codeRun(fn, f.main.input) ? { theirCode: codeRun(fn, f.main.input) } : {}),
      codeRight: right.value, codeRightChecked: right.checked, codeRightFailing: right.failing, followUps: slot.followUps,
    };
    if (slot.reason) q.reason = slot.reason;
    if (slot.followUps) q.cases = await buildCases(fn, right);
    else { q.cases = null; q.note = slot.reason || 'no follow-ups: there is no code to ask about'; }
    out.push(q);
  }
  out.forEach((q, i) => { q.index = i + 1; });
  plan.questions = out;
  return plan;
}

module.exports = { buildPlan };

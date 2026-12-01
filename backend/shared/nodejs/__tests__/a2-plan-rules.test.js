// The A2 plan, version 4 (the case design, every follow-up needs their own code): which question each student gets, the keys, "their code is right",
// and every case branch prepared per function (what-if output, what-if state, predict on buggy code). No student data: the code is the reference
// solution's variants, the runs are a fake Docker.
const fs = require('fs');
const path = require('path');
const lib = '../../../scripts/a2-import/lib';
const { decideSlots, renderQuestion, functionState } = require(`${lib}/plan-rules`);
const { buildPlan } = require(`${lib}/plan-build`);
const { renderReview, summarize } = require(`${lib}/plan-review`);
const { questionInputs } = require(`${lib}/reference`);
const { candidateInputs } = require(`${lib}/inputs`);
const { candidateEdits, findChanges } = require(`${lib}/what-if`);
const { stateCandidates } = require(`${lib}/state-vars`);
const { stepQuestion } = require(`${lib}/step-question`);
const { findState, valueOf } = require(`${lib}/what-if-state`);
const { planForRecord } = require('../../../scripts/a2-import/plan');
const { keyFrom } = require('../../../scripts/eval/a2/compute-keys');
const { makeFakeDocker } = require('./helpers/a2-plan-fakes');

const A2 = path.join(__dirname, '../../../scripts/eval/a2');
const questions = JSON.parse(fs.readFileSync(path.join(A2, 'questions.json'), 'utf8'));
const officialHeader = fs.readFileSync(path.join(A2, 'reference/functions.h'), 'utf8');
const driver = fs.readFileSync(path.join(A2, 'driver/main.cpp'), 'utf8');
const variant = (name) => fs.readFileSync(path.join(A2, 'variants', name, 'functions.cpp'), 'utf8');
const V01 = variant('v01-correct-a');
const V03 = variant('v03-reverse-loop-to-end');
const V10 = variant('v10-split-stub');
const FNS = ['reverseList', 'splitString', 'playCraps', 'mode'];

// the reference's answers from questions.json (spec and refStops are filled in there)
const reference = { inputs: Object.fromEntries(questionInputs(questions).map((i) => {
  const found = candidateInputs(questions, i.function).find((x) => x.cmd === i.cmd);
  return [i.cmd, { ...i, spec: found.spec, refStops: found.refStops || [] }];
})) };

const fnState = (over = {}) => ({ present: true, compiles: true, ...over });
const okRecord = (over = {}) => ({
  importId: 'id-1', githubUsername: 'amy', status: 'ok', headerUsed: 'official', outsideFunctionsError: null, modeNeeded: false,
  functions: { reverseList: fnState(), splitString: fnState(), playCraps: fnState(), mode: fnState() },
  inputs: Object.values(reference.inputs).map((i) => ({ function: i.function, cmd: i.cmd, output: i.spec, matchesSpec: true, unclearSpec: Boolean(i.unclearSpec), excludeFromQuestions: false, excludeReason: null })),
  ...over,
});
/** Set what their code prints on one input (and whether that matches the spec). */
function setOutput(record, cmd, output, extra = {}) {
  const e = record.inputs.find((i) => i.cmd === cmd);
  Object.assign(e, { output, matchesSpec: output === reference.inputs[cmd].spec, ...extra });
  return record;
}

describe('questions.json, version 5', () => {
  test('is version 5, without the M4 forms, fixed follow-ups and smaller logic questions, with the new templates and the edge inputs of the what-if questions', () => {
    expect(questions.version).toBe(5);
    FNS.forEach((fn) => { expect(questions.functions[fn]).not.toHaveProperty('small'); expect(questions.functions[fn].step.question).toEqual(expect.any(String)); });
    expect(questions.functions.reverseList.main.codeComparable).toBe(false);
    expect(questions.caseTemplates.change).toBe('What would you change in your code so it gives the right answer? Explain in words. You do not need to write code.');
    expect(questions).not.toHaveProperty('forms');
    expect(questions).not.toHaveProperty('fixedFollowUps');
    expect(questions.replaced).toContain('Nov 23');
    expect(questions.caseTemplates.whatIfState).toContain('When it stops for the {kth} time, what is {expression}?');
    expect(questions.caseTemplates.predictBuggy).toBe('This question is about how your code behaves, not what the assignment asks for.');
    FNS.forEach((fn) => questions.followUpInputs[fn].forEach((cmd) => expect(reference.inputs[cmd]).toBeDefined()));
  });

  test('there is no rotation in the plan any more: no form, no predict/tracing types', async () => {
    const plan = await build();
    expect(plan).not.toHaveProperty('form');
    expect(JSON.stringify(plan)).not.toMatch(/"type":"(tracing|predict|smallStep)"/);
  });
});

describe('the main questions and their keys', () => {
  test('the logic questions are the same for every student, with the keys of the design', () => {
    const f = questions.functions;
    expect(f.reverseList.main.question).toBe('To reverse {1, 2, 3, 4, 5} in place, how many swaps are needed?');
    expect(f.reverseList.main.key).toBe('2');
    expect(f.splitString.main.question).toBe('What does splitString return for ",a,,b" with delimiter \',\'?');
    expect(f.splitString.main.key).toBe('"", "a", "", "b"');
    expect(f.playCraps.main.question).toBe('What does playCraps return for {2, 2, 3, 4}?');
    expect(f.playCraps.main.key).toBe('1');
    expect(f.mode.main.question).toBe('What is the mode of {5, 2, 5, 2, 9}?');
    expect(f.mode.main.key).toBe('2');
  });

  test('the step questions of case 4 and their keys (worked out from the main input, not from anyone\'s code)', () => {
    const got = (fn) => { const s = stepQuestion(questions, fn); return [s.text, s.answerKey, s.compare]; };
    expect(got('reverseList')).toEqual(['Start with the vector {1, 2, 3, 4, 5}. Swap the first and last values, then swap the second and second-to-last values. What does the list look like now?', '[5, 4, 3, 2, 1]', 'value']);
    expect(got('splitString')).toEqual(['Reading the string ",a,,b" with delimiter \',\' from left to right, a new piece ends at each delimiter. Which pieces have you found when you reach the second delimiter?', '"", "a"', 'value']);
    expect(got('playCraps')).toEqual(['For the dice values {2, 2, 3, 4}, what is the sum of the first two dice, and does that end the game, or set a point?', '4, point', 'craps']);
    expect(got('mode')).toEqual(['For the numbers {5, 2, 5, 2, 9}, how many times does the most frequent value appear?', '2', 'value']);
    expect(stepQuestion(questions, 'playCraps').answerParts).toEqual({ sum: 4, outcome: 'point' });
  });

  test('the step question follows the input: only the swaps that exist, the delimiter count that reaches an empty piece, win / lose / point, the highest count', () => {
    const only = (fn, cmd, display = 'x') => stepQuestion({ functions: { [fn]: { main: { input: { cmd, display } }, step: questions.functions[fn].step } } }, fn);
    expect(only('reverseList', 'reverseList 1 2 3')).toMatchObject({ ok: true, answerKey: '[3, 2, 1]' });
    expect(only('reverseList', 'reverseList 1 2 3').text).not.toContain('second-to-last');
    expect(only('reverseList', 'reverseList 1 2').answerKey).toBe('[2, 1]');
    expect(only('reverseList', 'reverseList 1 2 3 4 5 6').answerKey).toBe('[6, 5, 3, 4, 2, 1]');
    expect(only('reverseList', 'reverseList 7')).toMatchObject({ ok: false, reason: expect.stringContaining('too short') });
    expect(only('splitString', 'splitString , a,b,,c')).toMatchObject({ answerKey: '"a", "b", ""' });
    expect(only('splitString', 'splitString , a,b,,c').text).toContain('third delimiter');
    expect(only('splitString', 'splitString , a,b,c').answerKey).toBe('"a", "b"');
    expect(only('splitString', 'splitString , abc').ok).toBe(false);
    expect(only('playCraps', 'playCraps 5 6').answerKey).toBe('11, win');
    expect(only('playCraps', 'playCraps 1 1').answerKey).toBe('2, lose');
    expect(only('playCraps', 'playCraps 3 4 1 1').answerKey).toBe('7, win');
    expect(only('playCraps', 'playCraps 6').ok).toBe(false);
    // an invalid die anywhere in the input makes the spec answer -1: no step question
    for (const cmd of ['playCraps 2 2 1 7', 'playCraps 0 3', 'playCraps 2 2 3 4 9 1']) expect(only('playCraps', cmd)).toMatchObject({ ok: false, reason: expect.stringContaining('not a die') });
    expect(only('mode', 'mode 9 2 9 4').answerKey).toBe('2');
    expect(only('mode', 'mode 3 1 3 1 3').answerKey).toBe('3');
  });

  test('keyFrom: the swap count for reverseList, the list without brackets for splitString, the output for the others', () => {
    expect(keyFrom('reverseList', '[5, 4, 3, 2, 1]', 2)).toBe('2');
    expect(keyFrom('splitString', '["", "a", "", "b"]')).toBe('"", "a", "", "b"');
    expect(keyFrom('playCraps', '1')).toBe('1');
  });

  // The keys were computed by running the reference. Check them again with a local compiler when there is one (GXX=... or g++ on PATH).
  const { findCompiler, makeLocalRunBatch } = require('../../../scripts/eval/a2/local-runner');
  const compiler = findCompiler();
  (compiler ? test : test.skip)('the keys are what the reference prints, and the swap count is the stops of the reference\'s swap line', async () => {
    const harness = require('../services/harness-builder');
    const code = fs.readFileSync(path.join(A2, 'reference/functions.cpp'), 'utf8');
    const meta = JSON.parse(fs.readFileSync(path.join(A2, 'reference/meta.json'), 'utf8'));
    const { runBatch } = makeLocalRunBatch({ gxx: compiler.gxx });
    const plain = harness.buildProgram({ header: officialHeader, studentSource: code, driver });
    const t = meta.interview.reverseList.tracing;
    const trace = harness.buildTraceProgram({ header: officialHeader, studentSource: code, driver, pauseLine: t.pauseLine, variables: t.variables });
    for (const fn of FNS) {
      for (const which of ['main']) {
        const { input, spec, key } = questions.functions[fn][which];
        const [run] = await runBatch([{ source: plain.source, stdin: input.cmd, timeLimitMs: 5000 }]);
        expect(run.stdout.trim()).toBe(spec);
        let swaps;
        if (fn === 'reverseList') {
          const [tr] = await runBatch([{ source: trace.source, stdin: input.cmd, timeLimitMs: 5000 }]);
          swaps = harness.parseAllStops(tr.stderr, trace.marker).length;
        }
        expect(keyFrom(fn, run.stdout.trim(), swaps)).toBe(key);
      }
    }
  });
});

describe('decideSlots', () => {
  const slotsOf = (record) => decideSlots({ record });
  const kinds = (r) => r.slots.map((s) => `${s.slot}:${s.function}:${s.kind}`);

  test('every function that compiles gets its logic main question', () => {
    expect(kinds(slotsOf(okRecord()))).toEqual(['reverseList:reverseList:logic', 'splitString:splitString:logic', 'playCraps:playCraps:logic']);
    expect(slotsOf(okRecord()).slots.every((s) => s.followUps)).toBe(true);
  });

  test('mode replaces a function that is completely missing, and takes its place', () => {
    const record = okRecord({ functions: { reverseList: fnState(), splitString: fnState({ present: false, compiles: false }), playCraps: fnState(), mode: fnState() } });
    const a = slotsOf(record);
    expect(kinds(a)).toEqual(['reverseList:reverseList:logic', 'splitString:mode:logic', 'playCraps:playCraps:logic']);
    expect(a.slots[1].replaces).toBe('splitString');
    expect(a.notes[0]).toContain('splitString is missing: mode replaces it');
  });

  test('a missing function with a missing mode has no question for the slot', () => {
    const record = okRecord({ functions: { reverseList: fnState(), splitString: fnState({ present: false }), playCraps: fnState(), mode: fnState({ present: false }) } });
    expect(slotsOf(record).slots[1]).toMatchObject({ kind: 'unaskable', function: 'mode', replaces: 'splitString' });
  });

  test('a function that exists but does not compile gets a compile-error question and no follow-ups, never mode', () => {
    const record = okRecord({ status: 'file_does_not_compile', functions: { reverseList: fnState({ compilesAlone: true }), splitString: fnState({ compilesAlone: false, firstError: { line: 23, message: "expected ';'" } }), playCraps: fnState({ compilesAlone: true }), mode: fnState({ compilesAlone: true }) } });
    const r = slotsOf(record);
    expect(r.slots[1]).toMatchObject({ kind: 'compileError', function: 'splitString', line: 23, message: "expected ';'", followUps: false });
    expect(r.slots[1].replaces).toBeUndefined();
  });

  test('a function that does not compile and has no error line keeps its logic question, with no follow-ups and the reason', () => {
    const record = okRecord({ status: 'file_does_not_compile', functions: { reverseList: fnState({ compilesAlone: true }), splitString: fnState({ compilesAlone: false, firstError: { line: null, message: 'driver.cpp: ambiguous' } }), playCraps: fnState({ compilesAlone: true }), mode: fnState({ compilesAlone: true }) } });
    expect(slotsOf(record).slots[1]).toMatchObject({ kind: 'logic', followUps: false });
    expect(slotsOf(record).slots[1].reason).toContain('no line to point to');
  });

  test('an error outside the functions replaces the first logic question (no follow-ups) and says which function', () => {
    const record = okRecord({ status: 'file_does_not_compile', outsideFunctionsError: { line: 78, message: 'expected primary-expression' }, functions: { reverseList: fnState({ compilesAlone: true }), splitString: fnState({ compilesAlone: true }), playCraps: fnState({ compilesAlone: true }), mode: fnState({ compilesAlone: true }) } });
    const r = slotsOf(record);
    expect(r.slots[0]).toMatchObject({ kind: 'compileErrorOutside', replacedFunction: 'reverseList', line: 78, followUps: false });
    expect(r.slots[1]).toMatchObject({ kind: 'logic', followUps: true });
    expect(r.notes.join(' ')).toContain('replaces the reverseList question');
  });

  test('nothing compiles: the first function gets a compile-error question, the other two keep their logic main questions with no follow-ups', () => {
    const record = okRecord({ status: 'nothing_compiles', functions: { reverseList: fnState({ compilesAlone: false, firstError: { line: 4, message: 'x' } }), splitString: fnState({ compilesAlone: false }), playCraps: fnState({ compilesAlone: false }), mode: fnState({ compilesAlone: false }) } });
    const r = slotsOf(record);
    expect(r.slots.map((s) => `${s.function}:${s.kind}:${s.followUps}`)).toEqual(['reverseList:compileError:false', 'splitString:logic:false', 'playCraps:logic:false']);
  });

  test('statuses without code have no plan', () => {
    expect(decideSlots({ record: { status: 'no_version_before_deadline' } }).noPlan).toContain('no code');
  });

  test('functionState', () => {
    expect(functionState(okRecord(), 'mode')).toBe('compiles');
    expect(functionState({ status: 'file_does_not_compile', functions: { mode: { present: true, compilesAlone: false } } }, 'mode')).toBe('compileError');
    expect(functionState({ status: 'ok', functions: { mode: { present: false } } }, 'mode')).toBe('missing');
  });
});

describe('the question texts', () => {
  test('main, debug, change, what-if output, what-if state, predict on buggy code and compile errors, exactly as the student sees them', () => {
    expect(renderQuestion(questions, 'main', { function: 'playCraps' })).toBe('What does playCraps return for {2, 2, 3, 4}?');
    expect(renderQuestion(questions, 'debug', { function: 'reverseList', output: '[3, 5, 8]', display: 'the vector {3, 5, 8}', spec: '[8, 5, 3]' })).toBe('Your reverseList returns [3, 5, 8] for the vector {3, 5, 8}. Why does it give that instead of [8, 5, 3]?');
    expect(renderQuestion(questions, 'change', {})).toBe('What would you change in your code so it gives the right answer? Explain in words. You do not need to write code.');
    expect(renderQuestion(questions, 'whatIf', { function: 'reverseList', line: 5, oldLine: 'int right = n - 1;', newLine: 'int right = n - 2;', display: 'the vector {1, 2, 3}' }))
      .toBe('Suppose line 5 of your reverseList were changed from `int right = n - 1;` to `int right = n - 2;`. With that change, what would the vector hold after your reverseList runs on the vector {1, 2, 3}?');
    expect(renderQuestion(questions, 'whatIfState', { function: 'splitString', line: 15, oldLine: 'start = pos + 1;', newLine: 'start = pos + 2;', breakpoint: 14, display: 'the string "a,b,c" with delimiter \',\'', k: 2, expression: 'start' }))
      .toBe('Suppose line 15 of your splitString were changed from `start = pos + 1;` to `start = pos + 2;`. You put a breakpoint on line 14 and run the changed splitString on the string "a,b,c" with delimiter \',\'. When it stops for the 2nd time, what is start?');
    expect(renderQuestion(questions, 'predictBuggy', { function: 'splitString', display: 'the string "a,b" with delimiter \',\'' })).toBe('What does your splitString return for the string "a,b" with delimiter \',\'? This question is about how your code behaves, not what the assignment asks for.');
    expect(renderQuestion(questions, 'predictBuggy', { function: 'reverseList', display: 'the vector {3, 5, 8}' })).toBe('What would the vector hold after your reverseList runs on the vector {3, 5, 8}? This question is about how your code behaves, not what the assignment asks for.');
    expect(renderQuestion(questions, 'compileError', { function: 'splitString', line: 23 })).toBe("Your splitString doesn't compile. The compiler points to line 23. What is wrong on that line, and how would you fix it?");
    expect(renderQuestion(questions, 'compileErrorOutside', { line: 78 })).toBe("Your code doesn't compile. The compiler points to line 78. What is wrong on that line, and how would you fix it?");
    expect(questions.clarify).toBe('Can you give the exact result?');
  });
});

const fakeDocker = makeFakeDocker({ base: V01, reference });
const build = (over) => buildPlan({ record: okRecord(), code: V01, studentHeader: null, assets: { officialHeader, driver, questions }, reference, docker: fakeDocker(), ...over });

describe('codeRight', () => {
  test('true when their code gives the spec answer on every safe candidate input', async () => {
    const plan = await build();
    plan.questions.forEach((q) => expect(q).toMatchObject({ kind: 'logic', codeRight: true, codeRightFailing: [] }));
    expect(plan.questions[0].codeRightChecked).toBe(candidateInputs(questions, 'reverseList').length);
  });

  test('false when one safe input differs, and it names that input', async () => {
    const record = setOutput(okRecord(), 'reverseList 3 5 8', '[3, 5, 8]');
    const plan = await build({ record, code: V03 });
    expect(plan.questions[0]).toMatchObject({ codeRight: false, codeRightFailing: ['reverseList 3 5 8'] });
    expect(plan.questions[1].codeRight).toBe(true);
  });

  test('inputs excluded by the sanitizer, unclear-spec inputs and inputs the spec does not define do not count', async () => {
    const record = okRecord();
    setOutput(record, 'reverseList 3 5 8', '[3, 5, 8]', { excludeFromQuestions: true, excludeReason: 'sanitizer: sanitizer' });
    setOutput(record, 'playCraps 3 4 7 1', '9', { unclearSpec: true });
    setOutput(record, 'splitString , ,apple,banana,orange', 'x');
    record.inputs.find((i) => i.cmd === 'splitString , ,apple,banana,orange').matchesSpec = false;
    const plan = await build({ record, code: V01 });
    expect(plan.questions[0].codeRight).toBe(true);
    expect(plan.questions[0].codeRightChecked).toBe(candidateInputs(questions, 'reverseList').length - 1);
    expect(plan.questions[2].codeRight).toBe(true);
    // the spec-defined input that differs does count
    expect(plan.questions[1].codeRight).toBe(false);
  });

  test('null when no input ran cleanly: nothing is known, so no case 1 or 3', async () => {
    const record = okRecord();
    record.inputs.filter((i) => i.function === 'reverseList').forEach((i) => { i.excludeFromQuestions = true; });
    const plan = await build({ record });
    expect(plan.questions[0].codeRight).toBeNull();
    expect(plan.questions[0].cases.case1.available).toBe(false);
    expect(plan.questions[0].cases.case3.available).toBe(false);
    expect(plan.questions[0].cases.case2.available).toBe(false); // no safe input shows a difference
    expect(plan.questions[0].cases.case4.available).toBe(true); // the step question needs no run
  });
});

describe('case 1: what-if output, then what-if state on a different line', () => {
  test('follow-up 1 is a what-if output on a standard or edge input that is not the main input, and the edge inputs of questions.json come first', async () => {
    const plan = await build();
    for (const q of plan.questions) {
      const f = q.cases.case1.followUp1;
      expect(f.type).toBe('whatIf');
      expect(f.input.cmd).not.toBe(q.mainInput.cmd);
      expect(['standard', 'target']).toContain(reference.inputs[f.input.cmd].group);
      expect(f.input.cmd).toBe(questions.followUpInputs[q.function][0]);
    }
  });

  test('the what-if shows the whole old and new line, with the answer from the changed copy and their output before the change', async () => {
    const plan = await build();
    const f = plan.questions[0].cases.case1.followUp1;
    expect(f).toMatchObject({ type: 'whatIf', answerType: 'code', answer: expect.stringMatching(/^changed reverseList /) });
    expect(f.text).toBe(`Suppose line ${f.line} of your reverseList were changed from \`${f.oldLine}\` to \`${f.newLine}\`. With that change, what would the vector hold after your reverseList runs on ${f.input.display}?`);
    expect(f.oldLine).not.toBe(f.newLine);
    expect(V01.split('\n')[f.line - 1].trim()).toBe(f.oldLine);
    expect(f.theirOutputBeforeTheChange).toBe(reference.inputs[f.input.cmd].spec);
  });

  test('follow-up 2 is a what-if state on a different line: a breakpoint in a loop, a variable of their own code, K at least 2, the value from the changed copy', async () => {
    const plan = await build();
    for (const q of plan.questions) {
      const f1 = q.cases.case1.followUp1;
      const f2 = q.cases.case1.followUp2;
      expect(f2).toMatchObject({ type: 'whatIfState', answerType: 'code', k: 2, answer: '20', valueBeforeTheChange: '2' });
      expect(f2.line).not.toBe(f1.line);
      expect(f2.sameChangeAsFollowUp1).toBeUndefined();
      expect(f2.text).toBe(`Suppose line ${f2.line} of your ${q.function} were changed from \`${f2.oldLine}\` to \`${f2.newLine}\`. You put a breakpoint on line ${f2.breakpoint} and run the changed ${q.function} on ${f2.input.display}. When it stops for the 2nd time, what is ${f2.expression}?`);
      // the expression and the lines are in THEIR function
      const lines = V01.split('\n');
      expect(lines[f2.line - 1].trim()).toBe(f2.oldLine);
      expect(lines.join('\n')).toContain(f2.expression.replace(/\.size\(\)$/, ''));
      expect(stateCandidates(V01, q.function).map((c) => c.line)).toContain(f2.breakpoint);
    }
  });

  test('with only one usable change, follow-up 2 is the what-if state of the same change, and the log says so', async () => {
    const first = await build();
    const line = first.questions[0].cases.case1.followUp1.line;
    const only = (cmd, at) => (at === line ? { code: 0, stdout: `changed ${cmd}\n`, san: { code: 0, stderr: '' } } : { code: 0, stdout: `${reference.inputs[cmd].spec}\n`, san: { code: 0, stderr: '' } });
    const plan = await build({ docker: fakeDocker({ whatIf: only }) });
    const c1 = plan.questions[0].cases.case1;
    expect(c1.followUp2).toMatchObject({ type: 'whatIfState', line, sameChangeAsFollowUp1: true });
    expect(plan.log.join(' ')).toContain('reverseList: case 1 follow-up 2 uses the same change as follow-up 1');
  });

  test('with no usable change, both follow-ups are marked "needs manual" and never replaced by a question the spec could answer', async () => {
    const same = (cmd) => ({ code: 0, stdout: `${reference.inputs[cmd].spec}\n`, san: { code: 0, stderr: '' } });
    const plan = await build({ docker: fakeDocker({ whatIf: same }) });
    for (const q of plan.questions) {
      expect(q.cases.case1.followUp1).toMatchObject({ type: 'whatIf', needsManual: true, unavailable: expect.any(String) });
      expect(q.cases.case1.followUp2).toMatchObject({ type: 'whatIfState', needsManual: true });
      expect(q.cases.case3.followUp1.needsManual).toBe(true);
    }
    expect(plan.log.join(' ')).toContain('case 1 follow-up 1 (whatIf) needs manual');
    const md = renderReview([plan]);
    expect(md).toContain('**NEEDS MANUAL**');
    expect(md).toMatch(/Follow-ups that need manual: \d+: /);
  });

  test('a sanitizer report makes a change unusable', async () => {
    const dirty = (cmd) => ({ code: 0, stdout: `changed ${cmd}\n`, san: { code: 0, stderr: 'ERROR: AddressSanitizer: heap-buffer-overflow' } });
    const plan = await build({ docker: fakeDocker({ whatIf: dirty }) });
    plan.questions.forEach((q) => expect(q.cases.case1.followUp1).toMatchObject({ needsManual: true, unavailable: expect.stringContaining('sanitizer') }));
  });

  test('a variable that does not trace, or a trace that changes the output, leaves follow-up 2 as "needs manual" with the reason; follow-up 1 stays', async () => {
    const docker = fakeDocker({ compileFails: (source) => source.includes('@@TRACE') });
    const plan = await build({ docker });
    plan.questions.forEach((q) => {
      expect(q.cases.case1.followUp1.type).toBe('whatIf');
      expect(q.cases.case1.followUp2).toMatchObject({ type: 'whatIfState', needsManual: true });
    });
    const real = fakeDocker();
    const impl = real.runPlain.getMockImplementation();
    real.runPlain.mockImplementation(async (args) => { const r = await impl(args); r.runs.forEach((x) => { x.stdout = 'different\n'; }); return r; });
    const changedOutput = await build({ docker: real });
    expect(changedOutput.questions[0].cases.case1.followUp2).toMatchObject({ needsManual: true, unavailable: expect.stringContaining('instrumentation changed behavior') });
  });

  test('mode replaces a missing function and gets its own what-if questions', async () => {
    const record = okRecord({ functions: { reverseList: fnState(), splitString: fnState({ present: false, compiles: false }), playCraps: fnState(), mode: fnState() } });
    const plan = await build({ record });
    expect(plan.questions[1]).toMatchObject({ slot: 'splitString', function: 'mode', replaces: 'splitString', kind: 'logic', text: 'What is the mode of {5, 2, 5, 2, 9}?', answerKey: '2' });
    expect(plan.questions[1].cases.case1.followUp1.text).toContain('your mode');
    expect(plan.questions[1].cases.case1.followUp2.type).toBe('whatIfState');
  });
});

describe('case 2: logic right, their code wrong', () => {
  const wrongReverse = () => setOutput(okRecord(), 'reverseList 3 5 8', '[3, 5, 8]');

  test('follow-up 1 shows their output and the spec answer on a safe target input where they disagree; follow-up 2 asks which line to change', async () => {
    const plan = await build({ record: wrongReverse(), code: V03 });
    const c2 = plan.questions[0].cases.case2;
    expect(c2.available).toBe(true);
    expect(c2.followUp1).toMatchObject({ type: 'debug', theirOutput: '[3, 5, 8]', specAnswer: '[8, 5, 3]', targeted: true, bug: 'v03', answerType: 'code' });
    expect(c2.followUp1.text).toBe('Your reverseList returns [3, 5, 8] for the vector {3, 5, 8}. Why does it give that instead of [8, 5, 3]?');
    expect(c2.followUp2).toMatchObject({ type: 'change', text: 'What would you change in your code so it gives the right answer? Explain in words. You do not need to write code.' });
    // cases 1 and 3 are not possible for this function
    expect(plan.questions[0].cases.case1.available).toBe(false);
    expect(plan.questions[0].cases.case3.available).toBe(false);
  });

  test('an input excluded by the sanitizer is never the debug input: the next input where they disagree is used', async () => {
    const record = wrongReverse();
    setOutput(record, 'reverseList 3 5 8', '[3, 5, 8]', { excludeFromQuestions: true, excludeReason: 'sanitizer: sanitizer' });
    setOutput(record, 'reverseList 1 2 3 4', '[1, 2, 3, 4]');
    const plan = await build({ record, code: V03 });
    expect(plan.questions[0].cases.case2.followUp1).toMatchObject({ theirOutput: '[1, 2, 3, 4]', targeted: false });
    expect(plan.questions[0].cases.case2.followUp1.input.cmd).toBe('reverseList 1 2 3 4');
  });
});

describe('case 3: logic wrong, their code right', () => {
  test('follow-up 1 is a what-if output on the MAIN input; follow-up 2 a what-if state on a different line', async () => {
    const plan = await build();
    for (const q of plan.questions) {
      const { followUp1: f1, followUp2: f2 } = q.cases.case3;
      expect(f1).toMatchObject({ type: 'whatIf', input: { cmd: q.mainInput.cmd } });
      expect(f2).toMatchObject({ type: 'whatIfState', k: 2 });
      expect(f2.line).not.toBe(f1.line);
    }
  });

  test('when the main input did not run cleanly, both follow-ups say so and need manual', async () => {
    const record = okRecord();
    const main = record.inputs.find((i) => i.cmd === 'playCraps 2 2 3 4');
    Object.assign(main, { excludeFromQuestions: true, excludeReason: 'sanitizer: sanitizer' });
    const plan = await build({ record });
    expect(plan.questions[2].cases.case3.followUp1).toMatchObject({ needsManual: true, unavailable: expect.stringContaining('main input did not run cleanly') });
    expect(plan.questions[2].cases.case3.followUp2.needsManual).toBe(true);
  });
});

describe('case 4: logic wrong, their code wrong', () => {
  const wrongSplit = () => setOutput(okRecord(), 'splitString , a,b,c', '["a", "b"]');

  test('follow-up 1 is the step question on the main input with its key worked out from the spec (the same for any code); follow-up 2 asks what THEIR code returns where it differs from the spec', async () => {
    const plan = await build({ record: wrongSplit(), code: V01 });
    const c4 = plan.questions[1].cases.case4;
    expect(c4.available).toBe(true);
    expect(c4.followUp1).toMatchObject({ type: 'stepQuestion', text: 'Reading the string ",a,,b" with delimiter \',\' from left to right, a new piece ends at each delimiter. Which pieces have you found when you reach the second delimiter?', answerKey: '"", "a"', answerType: 'logic', compare: 'value', input: { cmd: 'splitString , ,a,,b' }, theirCode: { status: 'ok', output: '["", "a", "", "b"]', spec: '["", "a", "", "b"]' } });
    const other = await build({ record: setOutput(okRecord(), 'reverseList 3 5 8', '[3, 5, 8]'), code: V03 });
    expect(other.questions[0].cases.case4.followUp1).toMatchObject({ type: 'stepQuestion', answerKey: '[5, 4, 3, 2, 1]', compare: 'value' });
    expect(plan.questions.map((q) => q.cases.case4.followUp1 && q.cases.case4.followUp1.type).filter(Boolean).every((type) => type !== 'smallLogic')).toBe(true);
    expect(c4.followUp2).toMatchObject({ type: 'predictBuggy', answer: '["a", "b"]', specAnswer: '["a", "b", "c"]', answerType: 'code', input: { cmd: 'splitString , a,b,c' } });
    expect(c4.followUp2.text).toBe('What does your splitString return for the string "a,b,c" with delimiter \',\'? This question is about how your code behaves, not what the assignment asks for.');
    expect(plan.questions[1].cases.case3.available).toBe(false);
  });

  test('the input is one where their output differs from the spec, never one where it agrees', async () => {
    const record = wrongSplit();
    setOutput(record, 'splitString , abc', '["abc"]');
    const plan = await build({ record });
    const f = plan.questions[1].cases.case4.followUp2;
    expect(f.answer).not.toBe(f.specAnswer);
  });

  test('when no safe input shows the difference, follow-up 2 needs manual (never a question the spec could answer)', async () => {
    const record = okRecord();
    record.inputs.filter((i) => i.function === 'reverseList').forEach((i) => { i.excludeFromQuestions = true; });
    const plan = await build({ record });
    expect(plan.questions[0].cases.case4.followUp2).toMatchObject({ type: 'predictBuggy', needsManual: true, unavailable: expect.stringContaining('no safe input was run') });
    expect(plan.log.join(' ')).toContain('reverseList: case 4 follow-up 2 (predictBuggy) needs manual');
  });
});

describe('case 4 when the main input of playCraps has an invalid die', () => {
  test('there is no step question: follow-up 1 needs manual, follow-up 2 is still prepared', async () => {
    const patched = JSON.parse(JSON.stringify(questions));
    patched.functions.playCraps.main.input = { cmd: 'playCraps 2 2 1 7', display: 'the dice values {2, 2, 1, 7}' };
    const record = setOutput(okRecord(), 'playCraps 5 6', '1');
    const plan = await build({ record, assets: { officialHeader, driver, questions: patched } });
    const c4 = plan.questions[2].cases.case4;
    expect(c4.followUp1).toMatchObject({ type: 'stepQuestion', needsManual: true, unavailable: expect.stringContaining('not a die') });
    expect(c4.followUp2).toMatchObject({ type: 'predictBuggy', answer: '1' });
    expect(plan.log.join(' ')).toContain('playCraps: case 4 follow-up 1 (stepQuestion) needs manual');
  });
});

describe('what their code gives, stored with every question that has an input', () => {
  test('the main question carries the output of their code on the main input and the spec answer, and says when the answer is not comparable with it', async () => {
    const plan = await build();
    expect(plan.questions[0]).toMatchObject({ codeComparable: false, theirCode: { input: 'the vector {1, 2, 3, 4, 5}', output: '[5, 4, 3, 2, 1]', status: 'ok', spec: '[5, 4, 3, 2, 1]' } });
    expect(plan.questions[1]).toMatchObject({ codeComparable: true, theirCode: { output: '["", "a", "", "b"]', status: 'ok', spec: '["", "a", "", "b"]' } });
    expect(plan.questions[2]).toMatchObject({ codeComparable: true, theirCode: { output: '1', spec: '1' } });
  });

  test('every follow-up with an input carries their code\'s result on it; what-if and predict also carry the spec answer', async () => {
    const plan = await build();
    const split = plan.questions[1];
    const w = split.cases.case1.followUp1;
    expect(w).toMatchObject({ type: 'whatIf', specAnswer: reference.inputs[w.input.cmd].spec, theirCode: { input: w.input.display, status: 'ok', spec: reference.inputs[w.input.cmd].spec } });
    expect(split.cases.case1.followUp2.theirCode).toMatchObject({ status: 'ok' });
    const buggy = (await build({ record: setOutput(okRecord(), 'splitString , a,b,c', '["a", "b"]'), code: V01 })).questions[1].cases;
    expect(buggy.case4.followUp2).toMatchObject({ type: 'predictBuggy', theirCode: { output: '["a", "b"]', spec: '["a", "b", "c"]' } });
    expect(buggy.case2.followUp1).toMatchObject({ type: 'debug', theirCode: { output: '["a", "b"]' } });
    expect(buggy.case4.followUp1.theirCode).toMatchObject({ input: split.mainInput.display });
  });

  test('a crash or a time limit is stored as such, with no output', async () => {
    const record = okRecord();
    const main = record.inputs.find((i) => i.cmd === 'playCraps 2 2 3 4');
    Object.assign(main, { plainStatus: 'runtime_error', output: null, excludeFromQuestions: true });
    const split = record.inputs.find((i) => i.cmd === 'splitString , ,a,,b');
    Object.assign(split, { plainStatus: 'time_limit', output: null, excludeFromQuestions: true });
    const plan = await build({ record });
    expect(plan.questions[2].theirCode).toMatchObject({ status: 'crashed', output: null, input: 'the dice values {2, 2, 3, 4}' });
    expect(plan.questions[1].theirCode).toMatchObject({ status: 'timed out', output: null });
  });

  test('the plan review shows what their code gives', async () => {
    const md = renderReview([await build()]);
    expect(md).toContain('Their code gives `[5, 4, 3, 2, 1]` on `the vector {1, 2, 3, 4, 5}`');
    expect(md).toContain('(the answer is a count, so it is not compared with this value)');
  });
});

describe('the what-if state finder (state-vars.js and what-if-state.js)', () => {
  test('finds loop lines and variables that carry state in THEIR code: counters, accumulators, partial results', () => {
    const exprs = (code, fn) => stateCandidates(code, fn).flatMap((c) => c.variables.map((v) => v.expr));
    expect(exprs(V01, 'reverseList')).toEqual(expect.arrayContaining(['left', 'right']));
    expect(exprs(V01, 'splitString')).toEqual(expect.arrayContaining(['parts.size()']));
    expect(exprs(V01, 'mode')).toEqual(expect.arrayContaining(['best', 'bestCount']));
    expect(exprs(variant('v02-correct-b'), 'splitString')).toEqual(expect.arrayContaining(['start', 'pos']));
    FNS.slice(0, 3).forEach((fn) => stateCandidates(V01, fn).forEach((c) => expect(c.variables.length).toBeLessThanOrEqual(3)));
  });

  test('a variable declared inside the loop body is not state (it starts over in every iteration), and a function without a loop has no candidate', () => {
    const code = ['int f(const vector<int>& v) {', '  int total = 0;', '  for (size_t i = 0; i < v.size(); i++) {', '    int twice = v[i] * 2;', '    total += twice;', '  }', '  return total;', '}', ''].join('\n');
    const found = stateCandidates(code, 'f');
    expect(found.flatMap((c) => c.variables.map((x) => x.expr))).not.toContain('twice');
    expect(found.some((c) => c.variables.some((x) => x.expr === 'total'))).toBe(true);
    expect(stateCandidates(['int g(int x) {', '  int y = x + 1;', '  return y;', '}', ''].join('\n'), 'g')).toEqual([]);
  });

  test('valueOf reads one variable of a stop', () => {
    expect(valueOf('start=3, pos=7', 'pos')).toBe('7');
    expect(valueOf('piece=""', 'piece')).toBe('""');
    expect(valueOf('a=1', 'b')).toBeNull();
  });

  test('K is a stop after the first, the value must move, and it is better when it differs from the unchanged code', async () => {
    const docker = fakeDocker();
    const parts = { header: officialHeader, studentSource: V01 };
    const edit = candidateEdits(V01, 'reverseList')[0];
    const inputs = [{ cmd: 'reverseList 1 2 3 4', display: 'the vector {1, 2, 3, 4}', output: 'changed reverseList 1 2 3 4', theirOutput: reference.inputs['reverseList 1 2 3 4'].spec }];
    const found = await findState({ docker, parts, driver, code: V01, fn: 'reverseList', edit, inputs });
    expect(found).toMatchObject({ ok: true, k: 2, answer: '20', valueBeforeTheChange: '2' });
    const flat = fakeDocker();
    const real = flat.runPlain.getMockImplementation();
    flat.runPlain.mockImplementation(async (args) => { const r = await real(args); r.runs.forEach((x) => { x.stderr = x.stderr.replace(/=\d+/g, '=5'); }); return r; });
    expect(await findState({ docker: flat, parts, driver, code: V01, fn: 'reverseList', edit, inputs })).toMatchObject({ ok: false, reason: expect.stringContaining('value that moves') });
    expect(await findState({ docker, parts, driver, code: V01, fn: 'reverseList', edit, inputs: [] })).toMatchObject({ ok: false });
  });
});

describe('never reveal outside case 2', () => {
  const textsOf = (plan) => plan.questions.flatMap((q) => ['case1', 'case3', 'case4'].flatMap((name) => ['followUp1', 'followUp2'].map((k) => ({ q, name, f: q.cases[name][k] }))).filter(({ f }) => f && f.text && f.input));
  const without = (text, display) => String(text).split(display).join('');

  test('no follow-up of cases 1, 3 and 4 states the main answer, the spec answer or the code\'s output (the input itself may be shown)', async () => {
    const record = setOutput(okRecord(), 'splitString , a,b,c', '["a", "b"]');
    for (const plan of [await build(), await build({ record, code: V01 })]) {
      for (const { q, f } of textsOf(plan)) {
        const text = without(f.text, f.input.display);
        const secrets = [q.answerKey, f.answer, f.specAnswer, f.theirOutputBeforeTheChange, f.valueBeforeTheChange].filter((s) => typeof s === 'string' && s.length >= 3);
        secrets.forEach((secret) => expect(text).not.toContain(secret));
      }
    }
  });

  test('case 2 is the only branch whose text shows their output and the spec answer', async () => {
    const plan = await build({ record: setOutput(okRecord(), 'reverseList 3 5 8', '[3, 5, 8]'), code: V03 });
    const debug = plan.questions[0].cases.case2.followUp1;
    expect(debug.text).toContain(debug.theirOutput);
    expect(debug.text).toContain(debug.specAnswer);
    for (const name of ['case1', 'case3', 'case4']) {
      for (const k of ['followUp1', 'followUp2']) {
        const f = plan.questions[0].cases[name][k];
        if (f && f.text) { expect(f.text).not.toContain(debug.specAnswer); expect(f.text).not.toContain(debug.theirOutput); }
      }
    }
    // the main question never carries an answer
    plan.questions.forEach((q) => expect(without(q.text, q.mainInput.display)).not.toContain(q.answerKey.length >= 3 ? q.answerKey : '\u0000'));
  });
});

describe('compile groups', () => {
  test('a function that does not compile gets the compile-error question with the compiler message as the answer key and no follow-ups', async () => {
    const record = okRecord({ status: 'file_does_not_compile', functions: { reverseList: fnState({ compilesAlone: true, headerUsed: 'official' }), splitString: fnState({ compilesAlone: false, firstError: { line: 23, message: "expected ';' before 'current'" } }), playCraps: fnState({ compilesAlone: true, headerUsed: 'official' }), mode: fnState({ compilesAlone: true, headerUsed: 'official' }) } });
    const plan = await build({ record, code: V01 });
    const q = plan.questions[1];
    expect(q).toMatchObject({ kind: 'compileError', function: 'splitString', line: 23, answerKey: "expected ';' before 'current'", cases: null, followUps: false });
    expect(q.text).toBe("Your splitString doesn't compile. The compiler points to line 23. What is wrong on that line, and how would you fix it?");
    expect(q.lineText).toBe(V01.split('\n')[22].trim());
  });

  test('an error outside the functions: "Your code doesn\'t compile..." replaces the first function\'s question', async () => {
    const record = okRecord({ status: 'file_does_not_compile', outsideFunctionsError: { line: 4, message: 'expected primary-expression' }, functions: { reverseList: fnState({ compilesAlone: true, headerUsed: 'official' }), splitString: fnState({ compilesAlone: true, headerUsed: 'official' }), playCraps: fnState({ compilesAlone: true, headerUsed: 'official' }), mode: fnState({ compilesAlone: true, headerUsed: 'official' }) } });
    const plan = await build({ record });
    expect(plan.questions[0]).toMatchObject({ kind: 'compileErrorOutside', replacedFunction: 'reverseList', line: 4, cases: null });
    expect(plan.questions[1].kind).toBe('logic');
    expect(plan.questions[1].cases.case1.available).toBe(true);
  });

  test('nothing compiles: the first function gets a compile-error question, the other two their logic main questions only; nothing is run', async () => {
    const record = okRecord({ status: 'nothing_compiles', functions: { reverseList: fnState({ compilesAlone: false, firstError: { line: 4, message: 'expected primary-expression' } }), splitString: fnState({ compilesAlone: false, firstError: { line: 12, message: 'x' } }), playCraps: fnState({ compilesAlone: false }), mode: fnState({ compilesAlone: false }) } });
    const docker = fakeDocker();
    const plan = await build({ record, docker });
    expect(plan.questions.map((q) => q.kind)).toEqual(['compileError', 'logic', 'logic']);
    expect(plan.questions[0]).toMatchObject({ function: 'reverseList', line: 4, answerKey: 'expected primary-expression' });
    expect(plan.questions[1]).toMatchObject({ text: 'What does splitString return for ",a,,b" with delimiter \',\'?', answerKey: '"", "a", "", "b"', cases: null, followUps: false });
    expect(plan.questions[2]).toMatchObject({ answerKey: '1', cases: null });
    expect(docker.runPlain).not.toHaveBeenCalled();
    expect(docker.runInputs).not.toHaveBeenCalled();
  });

  test('a record without code has no plan', async () => {
    const plan = await build({ record: { importId: 'z', githubUsername: 'late', status: 'no_version_before_deadline' } });
    expect(plan.noPlan).toContain('no code');
    expect(plan.questions).toEqual([]);
  });
});

describe('what-if edits', () => {
  test('are simple one-line changes inside the function; loop header lines come last; each find is on its line exactly once', () => {
    const edits = candidateEdits(V01, 'reverseList');
    expect(edits.length).toBeGreaterThan(0);
    const firstLoop = edits.findIndex((e) => e.loopHeader);
    if (firstLoop >= 0) edits.slice(firstLoop).forEach((e) => expect(e.loopHeader).toBe(true));
    const lines = V01.split('\n');
    edits.forEach((e) => {
      expect(lines[e.line - 1].split(e.find).length - 1).toBe(1);
      expect(e.newLine).toBe(lines[e.line - 1].replace(e.find, () => e.replace).trim());
      expect(e.find).not.toBe(e.replace);
    });
    expect(edits.some((e) => e.find === '- 1' && e.replace === '- 2')).toBe(true);
  });

  const inputs = [{ cmd: 'reverseList 1 2 3 4', display: 'the vector {1, 2, 3, 4}', spec: '[4, 3, 2, 1]', output: '[4, 3, 2, 1]' }];
  const parts = { header: officialHeader, studentSource: V01 };
  const find = (docker, over = {}) => findChanges({ docker, parts, driver, code: V01, fn: 'reverseList', inputs, ...over });

  test('is accepted when it is sanitizer-clean and changes the output; every change is on a line of its own', async () => {
    const r = await find(fakeDocker({ whatIf: () => ({ code: 0, stdout: '[3, 2, 1, 4]\n', san: { code: 0, stderr: '' } }) }));
    expect(r.changes.length).toBeGreaterThan(0);
    expect(r.changes[0].outcomes[0]).toMatchObject({ clean: true, differs: true, output: '[3, 2, 1, 4]' });
    expect(new Set(r.changes.map((c) => c.edit.line)).size).toBe(r.changes.length);
    expect(r.changes.length).toBeLessThanOrEqual(3);
  });

  test('is rejected with a sanitizer report, a crash, a time limit, an unchanged output, and when it would make the output the spec answer', async () => {
    const reject = async (whatIf) => (await find(fakeDocker({ whatIf }))).changes.length === 0;
    expect(await reject(() => ({ code: 0, stdout: '[3, 2, 1, 4]\n', san: { code: 0, stderr: 'ERROR: AddressSanitizer: heap-buffer-overflow' } }))).toBe(true);
    expect(await reject(() => ({ code: 0, stdout: '[3, 2, 1, 4]\n', san: { code: 0, stderr: 'x.cpp:3: runtime error: index out of bounds' } }))).toBe(true);
    expect(await reject(() => ({ code: 139, stdout: '', san: { code: 139, stderr: '' } }))).toBe(true);
    expect(await reject(() => ({ code: 124, stdout: '', san: { code: 124, stderr: '' } }))).toBe(true);
    expect(await reject(() => ({ code: 0, stdout: '[4, 3, 2, 1]\n', san: { code: 0, stderr: '' } }))).toBe(true);
    // their output is wrong and the edit would produce the spec answer: that is the fix
    const wrong = [{ ...inputs[0], output: '[1, 2, 3, 4]' }];
    const fix = await find(fakeDocker({ whatIf: () => ({ code: 0, stdout: '[4, 3, 2, 1]\n', san: { code: 0, stderr: '' } }) }), { inputs: wrong });
    expect(fix.changes).toEqual([]);
    expect(fix.reason).toContain('fix');
  });

  test('a clean run that does not change the output is kept as "clean" for the state question only when another input changes it', async () => {
    const two = [...inputs, { cmd: 'reverseList 10 20 30 40 50', display: 'x', spec: '[50, 40, 30, 20, 10]', output: '[50, 40, 30, 20, 10]' }];
    const r = await find(fakeDocker({ whatIf: (cmd) => ({ code: 0, stdout: cmd.includes('10 20') ? '[1]\n' : '[4, 3, 2, 1]\n', san: { code: 0, stderr: '' } }) }), { inputs: two });
    expect(r.changes[0].outcomes.map((o) => [o.clean, o.differs])).toEqual([[true, false], [true, true]]);
  });

  test('a window of several edits at once finds exactly the changes one after the other finds (only the time differs)', async () => {
    const whatIf = (cmd, line) => ({ code: 0, stdout: line % 2 ? `changed ${cmd}
` : `${reference.inputs[cmd].spec}
`, san: { code: 0, stderr: '' } });
    const one = await find(fakeDocker({ whatIf }), { window: 1, limit: 2 });
    const many = await find(fakeDocker({ whatIf }), { window: 5, limit: 2 });
    expect(many).toEqual(one);
    expect(one.changes.length).toBeGreaterThan(0);
  });

  test('the plan is the same with several workers: the docker object only says how many calls may overlap', async () => {
    const one = await build();
    const many = await build({ docker: { ...fakeDocker(), size: 4 } });
    expect(many).toEqual(one);
  });

  test('with no safe input there is no what-if', async () => {
    expect(await find(fakeDocker(), { inputs: [] })).toMatchObject({ changes: [], reason: expect.stringContaining('no safe input') });
  });
});

describe('plan-review and the stored plan', () => {
  test('the review has the summary and, per function, the main question and each case branch with the expected answer and its kind', async () => {
    const plan = await build({ record: okRecord({ githubUsername: 'amy' }) });
    const wrong = await build({ record: setOutput(okRecord({ importId: 'id-2', githubUsername: 'ben' }), 'reverseList 3 5 8', '[3, 5, 8]'), code: V03, docker: makeFakeDocker({ base: V03, reference })() });
    const md = renderReview([plan, wrong, { githubUsername: 'late', status: 'no_version_before_deadline', noPlan: 'no code', questions: [], notes: [], log: [] }], { records: { 'id-1': okRecord({ commitHash: 'abcdef123', headerUsed: 'student' }) } });
    expect(md).toContain('## Summary');
    expect(md).toContain('Students with a plan: 2.');
    expect(md).toContain('"Their code is right" per function');
    expect(md).toContain('Follow-ups prepared by type: ');
    expect(md).toContain('Follow-ups that need manual: ');
    expect(md).toContain('Compile groups: ');
    expect(md).toContain('## amy: status ok');
    expect(md).not.toContain('rotation');
    expect(md).toContain('> To reverse {1, 2, 3, 4, 5} in place, how many swaps are needed?');
    expect(md).toContain('Expected answer (logic answer, the spec): `2`');
    expect(md).toContain('**Case 1: logic answer right, their code right**');
    expect(md).toContain('**Case 4: logic answer wrong, their code wrong**');
    expect(md).toContain('(whatIfState):');
    expect(md).toContain('breakpoint on line');
    expect(md).toContain('(predictBuggy):');
    expect(md).toContain('Expected answer (code answer, from their code): `20`');
    expect(md).toContain('Your reverseList returns [3, 5, 8] for the vector {3, 5, 8}. Why does it give that instead of [8, 5, 3]?');
    expect(md).toContain('Not possible for this student: their code is right for this function');
    expect(md).toContain('No plan: no code');
    const s = summarize([plan, wrong]);
    expect(s.codeRight.reverseList).toEqual({ right: 1, wrong: 1, unknown: 0 });
    expect(s.types.whatIf).toBeGreaterThan(0);
    expect(s.types.whatIfState).toBeGreaterThan(0);
    expect(s.types.predictBuggy).toBeGreaterThan(0);
    expect(s.needsManual).toEqual([]);
  });

  test('the plan stored in a record has no line text', async () => {
    const record = okRecord({ status: 'file_does_not_compile', functions: { reverseList: fnState({ compilesAlone: true, headerUsed: 'official' }), splitString: fnState({ compilesAlone: false, firstError: { line: 23, message: "expected ';' before 'current'" } }), playCraps: fnState({ compilesAlone: true, headerUsed: 'official' }), mode: fnState({ compilesAlone: true, headerUsed: 'official' }) } });
    const plan = await build({ record });
    expect(JSON.stringify(plan)).toContain('lineText');
    const stored = planForRecord(plan);
    expect(JSON.stringify(stored)).not.toContain('lineText');
    expect(stored.questions[1].text).toBe(plan.questions[1].text);
    expect(stored.version).toBe(5);
  });
});

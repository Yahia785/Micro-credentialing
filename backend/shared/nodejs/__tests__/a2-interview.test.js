// The interview-only flow of the A2 pilot (host.a2), the case design: start from an importId, the runtime truth, the main check and the clarify,
// the four cases, the check of every kind of follow-up (what-if output, what-if state, predict on buggy code), "don't know" and "explained, no value",
// the labels, and that the GitHub username never reaches an interview record or a model.
jest.mock('../db/interviews', () => require('./helpers/a2-memory').makeMemoryInterviews());
jest.mock('../db/submissions');
jest.mock('../db/milestones');
jest.mock('../a2/imported-store');
jest.mock('../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));

const interviews = require('../db/interviews');
const { getMilestone } = require('../db/milestones');
const importedStore = require('../a2/imported-store');
const { startPracticeInterview, prepareInterview, submitAnswer, getInterview } = require('../services/interview-service');
const a2 = require('../services/a2-interview');
const planConfig = require('../a2/plan-config');
const { checkValue, judgeExplanation, compareValue, givesNoValue, matchFlags, checkCraps, CHECK_SYSTEM, JUDGE_SYSTEM } = require('../a2/check');
const { ValidationError } = require('../utils/errors');
const { IMPORT_ID, USERNAME, CODE, formAPlan, brokenPlan, crapsQuestion, okRecord, MILESTONE, RUNTIME } = require('./helpers/a2-fixture');
const { fakeRunBatch, fakeModel } = require('./helpers/a2-fakes');

const NOW = Date.parse('2026-02-01T10:00:00Z');
const ADMIN = 'admin-1';
const counter = () => jest.fn(async () => {});
const changedWhen = (source) => source.includes('size_t start = 1;') || source.includes('? -2 : 1') || source.includes('pos + 2');

async function start(plan = formAPlan(), { runtime = RUNTIME, status } = {}) {
  importedStore.getRecord.mockResolvedValue(okRecord(plan));
  importedStore.getCode.mockResolvedValue({ code: CODE, header: null });
  const started = await startPracticeInterview({ userId: ADMIN, importId: IMPORT_ID, milestoneId: MILESTONE.milestoneId, now: NOW, invokePrepare: async () => {} });
  const runBatch = fakeRunBatch({ ...runtime, ...(status && { status }), changedWhen });
  const prepared = await prepareInterview({ interviewId: started.interviewId, runBatch, countRun: counter(), now: NOW });
  return { started, prepared, runBatch, id: started.interviewId };
}
let clockAt = 0;
const answer = (id, text, model) => { clockAt += 1000; return submitAnswer({ userId: ADMIN, interviewId: id, answer: text, now: NOW + clockAt, converseFn: model, clock: () => 0 }); };
const metaOf = (id) => interviews.store.get(id).meta;
/** Put the interview at one function (its main question is asked next), as the scripted run does. */
function goTo(id, index) {
  const stored = interviews.store.get(id);
  stored.turns[0].text = a2.positionAt(stored.meta, index);
}
const pathOf = (id, index = 0) => metaOf(id).a2Log[index].path;
const entryOf = (id, index = 0) => metaOf(id).a2Log[index];
const REV = 0;
const SPLIT = 1;
const CRAPS = 2;

beforeEach(() => {
  interviews.reset();
  clockAt = 0;
  jest.clearAllMocks();
  getMilestone.mockResolvedValue(MILESTONE);
});

describe('start from an importId', () => {
  it('ties the interview to the importId (no submission), keeps the plan, asks the first main question word for word', async () => {
    const { started } = await start();
    const meta = metaOf(started.interviewId);
    expect(meta).toMatchObject({ importId: IMPORT_ID, interviewOnly: true, source: 'a2-pilot', isPractice: true, promptVersion: 'host.a2', userId: ADMIN });
    expect(meta).not.toHaveProperty('submissionId');
    expect(meta.configSnapshot.timeLimitMinutes).toBe(20);
    expect(started.question).toBe(formAPlan().questions[0].text);
    expect(started.questionCount).toBe(3);
    expect(meta.a2Log).toHaveLength(3);
    expect(meta.a2Log[0].path).toEqual([expect.objectContaining({ step: 'main', kind: 'logic', expected: '2', expectedSource: 'spec', studentAnswer: null })]);
  });

  it('never stores the GitHub username on the interview, and refuses a plan from an older design', async () => {
    const { id } = await start();
    await answer(id, '2', fakeModel());
    expect(JSON.stringify(interviews.store.get(id))).not.toContain(USERNAME);
    importedStore.getRecord.mockResolvedValue({ ...okRecord(), plan: { ...formAPlan(), version: 2 } });
    await expect(startPracticeInterview({ userId: ADMIN, importId: IMPORT_ID, milestoneId: MILESTONE.milestoneId })).rejects.toThrow('older design');
    importedStore.getRecord.mockResolvedValue({ ...okRecord(), plan: { noPlan: 'no code' } });
    await expect(startPracticeInterview({ userId: ADMIN, importId: IMPORT_ID, milestoneId: MILESTONE.milestoneId })).rejects.toBeInstanceOf(ValidationError);
  });

  it('gives the 20 minute clock when the interview is ready', async () => {
    const { id } = await start();
    expect(metaOf(id).deadline).toBe(new Date(NOW + 20 * 60000).toISOString());
  });
});

describe('the runtime is the truth of the code answers', () => {
  it('runs only what can be asked: cases 2 and 4 for code that is wrong, cases 1 and 3 for code that is right', async () => {
    const { runBatch, id } = await start();
    const cmds = runBatch.calls.map((c) => `${c.cmd}${c.trace ? ' [trace]' : ''}`);
    // reverseList (code wrong): the debug input, which is also the input of the predict on buggy code
    expect(cmds).toEqual(expect.arrayContaining(['reverseList 3 5 8']));
    expect(cmds).not.toContain('reverseList 1 2 3 4 5');
    // splitString (code right): the what-if output, the what-if state (a plain and a trace run of the changed copy)
    expect(cmds).toEqual(expect.arrayContaining(['splitString , a,b,c', 'splitString , a,b,c [trace]', 'splitString , ,a,,b', 'splitString , ,a,,b [trace]']));
    const truth = entryOf(id, SPLIT).truth;
    expect(truth['case1.followUp1']).toMatchObject({ answer: '["x", "b", "c"]', source: 'runtime', mismatch: null });
    expect(truth['case1.followUp2']).toMatchObject({ answer: '3', source: 'runtime', mismatch: null });
    expect(truth['case3.followUp1']).toMatchObject({ answer: '["a", "", "b"]', source: 'runtime' });
    expect(truth['case3.followUp2']).toMatchObject({ answer: '3', source: 'runtime' });
    expect(entryOf(id, REV).truth['case2.followUp1']).toMatchObject({ answer: '[3, 5, 8]', source: 'runtime' });
    expect(entryOf(id, REV).truth['case4.followUp2']).toMatchObject({ answer: '[3, 5, 8]', source: 'runtime' });
    // a follow-up that needs manual is not run
    expect(Object.keys(entryOf(id, CRAPS).truth).sort()).toEqual(['case1.followUp1', 'case3.followUp1']);
  });

  it('logs a mismatch flag when the runtime differs from the plan, and the check uses the runtime result', async () => {
    const runtime = { ...RUNTIME, stops: { ...RUNTIME.stops, 'splitString , a,b,c': ['start=0', 'start=4'] } };
    const { id } = await start(formAPlan(), { runtime });
    expect(entryOf(id, SPLIT).truth['case1.followUp2']).toMatchObject({ answer: '4', source: 'runtime', mismatch: { kind: 'runtime_differs_from_plan', plan: '3', runtime: '4' } });
    goTo(id, SPLIT);
    const model = fakeModel();
    await answer(id, '"", "a", "", "b"', model);
    await answer(id, '["x", "b", "c"]', model);
    await answer(id, '4', model);
    expect(pathOf(id, SPLIT)[2]).toMatchObject({ type: 'whatIfState', expected: '4', expectedSource: 'code', result: 'right', mismatch: { kind: 'runtime_differs_from_plan' } });
  });

  it('uses the plan\'s answer and says so when the program could not be run', async () => {
    const { id } = await start(formAPlan(), { status: { 'playCraps 2 2 1 2 3 4': 'runtime_error' } });
    expect(entryOf(id, CRAPS).truth['case1.followUp1']).toMatchObject({ answer: '1', source: 'plan', mismatch: { kind: 'runtime_unavailable', runtime: null }, note: expect.stringContaining('runtime_error') });
    goTo(id, CRAPS);
    const model = fakeModel();
    await answer(id, '1', model);
    expect(pathOf(id, CRAPS)[1]).toMatchObject({ expectedSource: 'code (plan)', mismatch: { kind: 'runtime_unavailable' } });
  });

  it('runs nothing for compile-error and logic-only questions', async () => {
    const { runBatch } = await start(brokenPlan());
    expect(runBatch.calls).toEqual([]);
  });
});

describe('the main question and the unclear answer', () => {
  it('checks against the spec key by comparison, without the model when it is clear', async () => {
    const { id } = await start();
    const model = fakeModel();
    await answer(id, '2', model);
    expect(model.requests).toHaveLength(0);
    expect(pathOf(id)[0]).toMatchObject({ result: 'right', method: 'compare' });
    expect(entryOf(id)).toMatchObject({ logicRight: true, case: 2 });
  });

  it('a list answer counts the empty pieces: "a", "b" is wrong for "", "a", "", "b" even though the letters are the same', async () => {
    expect(compareValue({ kind: 'predict', expected: '"", "a", "", "b"', answer: '"a", "b"' })).toBe('wrong');
    expect(compareValue({ kind: 'predict', expected: '"", "a", "", "b"', answer: '[ "" , "a" ,"", "b" ]' })).toBe('correct');
    expect(compareValue({ kind: 'predict', expected: '"", "a", "", "b"', answer: 'a b' })).toBeNull();
  });

  it('an unclear answer is asked once "Can you give the exact result?" (not a follow-up), then checked again', async () => {
    const { id } = await start();
    goTo(id, CRAPS);
    const model = fakeModel();
    const next = await answer(id, 'Somebody wins at some point', model);
    expect(next.question).toBe('Can you give the exact result?');
    expect(pathOf(id, CRAPS).map((s) => [s.step, s.result])).toEqual([['main', 'unclear'], ['clarify', null]]);
    expect(entryOf(id, CRAPS).clarified).toBe(true);
    expect(interviews.store.get(id).turns.at(-1)).toMatchObject({ kind: 'follow_up', clarify: true });
    const after = await answer(id, '1', model);
    expect(pathOf(id, CRAPS)[1]).toMatchObject({ step: 'clarify', result: 'right' });
    expect(entryOf(id, CRAPS)).toMatchObject({ logicRight: true, case: 1 });
    expect(after.question).toBe(formAPlan().questions[2].cases.case1.followUp1.text);
  });

  it('still unclear after the clarify: logged as unclear and routed as logic wrong (case 3 for code that is right)', async () => {
    const { id } = await start();
    goTo(id, CRAPS);
    const model = fakeModel();
    await answer(id, 'It depends on the point number', model);
    const next = await answer(id, 'not sure, maybe 1 or 2', model);
    expect(pathOf(id, CRAPS)[1]).toMatchObject({ step: 'clarify', result: 'unclear' });
    expect(entryOf(id, CRAPS)).toMatchObject({ logicRight: false, case: 3 });
    expect(next.question).toBe(formAPlan().questions[2].cases.case3.followUp1.text);
    expect(entryOf(id, CRAPS).label).toBeNull();
  });
});

describe('the case', () => {
  const plan = formAPlan();
  const routes = [
    ['case 1: logic right, code right', CRAPS, '1', 1, plan.questions[2].cases.case1.followUp1.text],
    ['case 2: logic right, code wrong', REV, '2', 2, 'Your reverseList returns [3, 5, 8] for the vector {3, 5, 8}. Why does it give that instead of [8, 5, 3]?'],
    ['case 3: logic wrong, code right', CRAPS, '0', 3, plan.questions[2].cases.case3.followUp1.text],
    ['case 4: logic wrong, code wrong', REV, '5', 4, 'Start with the vector {1, 2, 3, 4, 5}. Swap the first and last values, then swap the second and second-to-last values. What does the list look like now?'],
  ];
  it.each(routes)('%s', async (_name, index, typed, expectedCase, firstFollowUp) => {
    const { id } = await start();
    goTo(id, index);
    const next = await answer(id, typed, fakeModel());
    expect(entryOf(id, index)).toMatchObject({ case: expectedCase, caseMeaning: a2.CASE_MEANING[expectedCase] });
    expect(next.question).toBe(firstFollowUp);
    expect(interviews.store.get(id).turns.at(-1)).toMatchObject({ kind: 'follow_up' });
  });

  it('codeRight null (no safe input ran) takes the case 4 path, whatever the logic answer', async () => {
    const plan = formAPlan();
    plan.questions[2] = { ...crapsQuestion({ codeRight: null }), index: 3 };
    plan.questions[2].cases.case1 = { available: false, reason: 'no safe input was run' };
    plan.questions[2].cases.case3 = { available: false, reason: 'x' };
    plan.questions[2].cases.case4 = { available: true, followUp1: { type: 'stepQuestion', input: { cmd: 'playCraps 2 2 3 4', display: 'the dice values {2, 2, 3, 4}' }, text: 'For the dice values {2, 2, 3, 4}, what is the sum of the first two dice, and does that end the game, or set a point?', answerKey: '4, point', answerType: 'logic', compare: 'craps', answerParts: { sum: 4, outcome: 'point' } }, followUp2: { type: 'predictBuggy', unavailable: 'no safe input was run', needsManual: true } };
    const { id } = await start(plan);
    goTo(id, CRAPS);
    const next = await answer(id, '1', fakeModel()); // logic RIGHT
    expect(entryOf(id, CRAPS)).toMatchObject({ logicRight: true, case: 4, caseNote: expect.stringContaining('case 4 path') });
    expect(next.question).toBe('For the dice values {2, 2, 3, 4}, what is the sum of the first two dice, and does that end the game, or set a point?');
  });

  it('the fixed follow-ups of the M4 flow are not used: every follow-up comes from the plan\'s case', async () => {
    const { id } = await start();
    await answer(id, '2', fakeModel());
    expect(JSON.stringify(interviews.store.get(id).turns)).not.toContain('fixedFollowUp');
  });
});

describe('the follow-up checks', () => {
  it('case 1 what-if output and what-if state are checked against what their code does (the runtime); a wrong answer is wrong', async () => {
    const { id } = await start();
    goTo(id, SPLIT);
    const model = fakeModel();
    await answer(id, '"", "a", "", "b"', model);
    const second = await answer(id, '["x", "b", "c"]', model);
    expect(pathOf(id, SPLIT)[1]).toMatchObject({ step: 'followUp1', type: 'whatIf', expected: '["x", "b", "c"]', expectedSource: 'code', result: 'right', method: 'compare' });
    expect(second.question).toContain('You put a breakpoint on line 14 and run the changed splitString');
    await answer(id, 'It would stay the same', model);
    expect(pathOf(id, SPLIT)[2]).toMatchObject({ type: 'whatIfState', expected: '3', expression: 'start', result: 'wrong' });
    expect(entryOf(id, SPLIT).label).toBe('case 1 | what-if: right | what-if state: wrong');
  });

  it('"it stays the same" to a what-if is the value before the change: wrong when the change shows in the answer', async () => {
    const { id } = await start();
    goTo(id, SPLIT);
    const model = fakeModel();
    await answer(id, '"", "a", "", "b"', model);
    await answer(id, 'It would stay the same', model);
    expect(pathOf(id, SPLIT)[1]).toMatchObject({ type: 'whatIf', result: 'wrong', decidedBy: 'plain', modelUsed: false, before: '["a", "b", "c"]' });
    expect(model.requests).toHaveLength(0);
  });

  it('a state answer may lead with the expression asked about ("start is 3")', async () => {
    const { id } = await start();
    goTo(id, SPLIT);
    const model = fakeModel();
    await answer(id, '"", "a", "", "b"', model);
    await answer(id, '["x", "b", "c"]', model);
    await answer(id, 'start is 3', model);
    expect(pathOf(id, SPLIT)[2]).toMatchObject({ result: 'right', method: 'compare' });
    expect(entryOf(id, SPLIT).label).toBe('case 1 | what-if: right | what-if state: right');
  });

  it('case 3: both follow-ups are what-if questions on their own code, checked against the runtime', async () => {
    const { id } = await start();
    goTo(id, SPLIT);
    const model = fakeModel();
    await answer(id, '"a", "b"', model); // logic wrong
    await answer(id, '["a", "", "b"]', model);
    expect(pathOf(id, SPLIT)[1]).toMatchObject({ type: 'whatIf', expected: '["a", "", "b"]', result: 'right' });
    expect(pathOf(id, SPLIT)[2]).toMatchObject({ type: 'whatIfState', expected: '3', expression: 'start' });
    await answer(id, '3', model);
    expect(pathOf(id, SPLIT)[2]).toMatchObject({ result: 'right' });
    expect(entryOf(id, SPLIT).label).toBe('case 3 | what-if: right | what-if state: right');
  });

  it('case 4: the step question is checked against the spec; predict on buggy code against what their code returns', async () => {
    const { id } = await start();
    const model = fakeModel();
    await answer(id, '5', model);
    await answer(id, '5 4 3 2 1', model);
    expect(pathOf(id)[1]).toMatchObject({ type: 'stepQuestion', expected: '[5, 4, 3, 2, 1]', expectedSource: 'spec', result: 'right', matchesSpec: 'yes' });
    expect(pathOf(id)[1].text).toBe('Start with the vector {1, 2, 3, 4, 5}. Swap the first and last values, then swap the second and second-to-last values. What does the list look like now?');
    expect(pathOf(id)[2]).toMatchObject({ type: 'predictBuggy', expected: '[3, 5, 8]', expectedSource: 'code' });
    expect(pathOf(id)[2].text).toContain('This question is about how your code behaves, not what the assignment asks for.');
    await answer(id, '[8, 5, 3]', model); // what the assignment asks for, not what their code does
    expect(pathOf(id)[2].result).toBe('wrong');
    expect(entryOf(id).label).toBe('case 4 | step: right | predict: wrong');
  });

  it('case 2: "why" and "what would you change" are judged by the checker model with their code, the input, their output and the spec answer, with the quote it relied on', async () => {
    const { id } = await start();
    const model = fakeModel({ judge: ({ answer: text }) => (/size/.test(text) ? 'right' : 'partly') });
    await answer(id, '2', model);
    await answer(id, 'The loop runs to vec.size() so every pair is swapped twice', model);
    const why = pathOf(id)[1];
    expect(why).toMatchObject({ type: 'debug', expectedSource: 'model', result: 'right', method: 'model', quote: expect.stringContaining('vec.size()') });
    const sent = model.requests.find((r) => String(r.system).startsWith("You judge a student's"));
    const message = sent.messages[0].content[0].text;
    expect(message).toContain('5:         swap(vec[i], vec[vec.size() - 1 - i]);'); // their code with line numbers
    expect(message).toContain('Input: the vector {3, 5, 8}');
    expect(message).toContain('Their function printed: [3, 5, 8]');
    expect(message).toContain('The specification says it should print: [8, 5, 3]');
    await answer(id, 'Something on line 4', model);
    expect(pathOf(id)[2]).toMatchObject({ type: 'change', result: 'partly', quote: 'Something on line 4' });
    expect(entryOf(id).label).toBe('case 2 | why: right | change: partly');
    expect(pathOf(id)[2].text).toBe('What would you change in your code so it gives the right answer? Explain in words. You do not need to write code.');
    expect(pathOf(id)[2]).not.toHaveProperty('matchesSpec');
    expect(pathOf(id)[2]).not.toHaveProperty('matchesCode');
    expect(model.requests.at(-1).messages[0].content[0].text).toContain('Their earlier answer to "why": The loop runs to vec.size()');
  });

  it('the judge\'s verdict stands only with a quote that is in the answer; otherwise it is unclear', async () => {
    const bad = async () => ({ text: JSON.stringify({ verdict: 'right', quote: 'words the student never wrote' }), inputTokens: 1, outputTokens: 1, latencyMs: 1 });
    const result = await judgeExplanation({ mode: 'why', question: 'q', code: CODE, input: 'x', theirOutput: 'y', specAnswer: 'z', answer: 'my loop is wrong', converseFn: bad, modelId: 'm' });
    expect(result).toMatchObject({ verdict: 'unclear', note: 'the quote is not in the answer' });
  });

  it('an unclear follow-up answer gets no clarify: it is logged as unclear and the interview moves on', async () => {
    const { id } = await start();
    goTo(id, SPLIT);
    const model = fakeModel();
    await answer(id, '"", "a", "", "b"', model);
    const next = await answer(id, 'maybe it depends on the input', model);
    expect(pathOf(id, SPLIT)[1].result).toBe('unclear');
    expect(next.question).toContain('You put a breakpoint on line 14'); // the next follow-up, not a clarify
    expect(pathOf(id, SPLIT).filter((s) => s.step === 'clarify')).toHaveLength(0);
  });

  it('a follow-up answer never gets its own follow-up: after follow-up 2 the next function begins', async () => {
    const { id } = await start();
    goTo(id, SPLIT);
    const model = fakeModel();
    await answer(id, '"", "a", "", "b"', model);
    await answer(id, '["x", "b", "c"]', model);
    const last = await answer(id, '3', model);
    expect(last.question).toBe(formAPlan().questions[2].text);
    expect(pathOf(id, SPLIT).filter((s) => s.step.startsWith('followUp'))).toHaveLength(2);
  });

  it('a follow-up that needs manual is replaced by the backup question of the function (the fixed question, not skipped)', async () => {
    const { id } = await start();
    goTo(id, CRAPS);
    const model = fakeModel();
    await answer(id, '1', model);
    const backup = await answer(id, '1', model);
    expect(backup.question).toBe('Inside playCraps, the loop is for (int i = 2; i < rolls.size(); i += 2). For a vector of size 6, which values does i take?');
    const last = await answer(id, '2, 4', model);
    expect(last).toEqual({ ended: true, status: 'completed' });
    expect(pathOf(id, CRAPS).filter((s) => s.step.startsWith('followUp'))).toHaveLength(2);
    expect(entryOf(id, CRAPS).label).toBe('case 1 | what-if: right | backup: right');
  });

  it('checkValue compares first and asks the model only when that is not clear', async () => {
    const model = fakeModel();
    expect((await checkValue({ kind: 'predict', expected: '[3, 5, 8]', question: 'q', answer: '3,5,8', converseFn: model, modelId: 'm' })).verdict).toBe('correct');
    expect(model.requests).toHaveLength(0);
    const unclear = await checkValue({ kind: 'predict', expected: '[3, 5, 8]', question: 'q', answer: 'it depends on things', converseFn: fakeModel({ decide: () => 'unclear' }), modelId: 'm' });
    expect(unclear.verdict).toBe('unclear');
  });
});

describe('"don\'t know" and "explained, no value"', () => {
  it.each(["I don't know", "I'm not sure", 'no idea', 'not sure about the exact answer', 'I do not know', 'dunno', 'Not sure, maybe half of them'])('"%s" says the student does not know', (text) => {
    expect(a2.saysDontKnow(text)).toBe(true);
  });

  it.each(['2', 'I think it is 2 but I am not sure', 'It depends on how the loop is written', 'not sure if it is "a" or "b"', 'it returns [1, 2]', 'maybe', 'I am not sure at all what the loop does when the vector is empty so I would need to look'])('"%s" is not a plain "don\'t know"', (text) => {
    expect(a2.saysDontKnow(text)).toBe(false);
  });

  it('on the main question: no clarify, not right, so the case follows their code (case 3 for right code, case 4 for wrong code); the step and the label say "don\'t know"', async () => {
    const { id } = await start();
    goTo(id, SPLIT);
    const model = fakeModel();
    const next = await answer(id, "I don't know", model);
    expect(model.requests).toHaveLength(0);
    expect(pathOf(id, SPLIT)[0]).toMatchObject({ step: 'main', result: "don't know", method: 'compare', decidedBy: 'dont-know', modelUsed: false });
    expect(pathOf(id, SPLIT).filter((s) => s.step === 'clarify')).toHaveLength(0);
    expect(entryOf(id, SPLIT)).toMatchObject({ logicRight: false, case: 3, clarified: false });
    expect(next.question).toBe(formAPlan().questions[1].cases.case3.followUp1.text);
    await answer(id, '["a", "", "b"]', model);
    await answer(id, 'no idea', model);
    expect(pathOf(id, SPLIT)[2]).toMatchObject({ type: 'whatIfState', result: "don't know" });
    expect(entryOf(id, SPLIT).label).toBe("case 3 | main: don't know | what-if: right | what-if state: don't know");
    goTo(id, REV);
    await answer(id, "I'm not sure", model);
    expect(entryOf(id, REV)).toMatchObject({ logicRight: false, case: 4 });
  });

  it('a "don\'t know" after the clarify question counts as not right too, and the label says it', async () => {
    const { id } = await start();
    goTo(id, CRAPS);
    const model = fakeModel();
    await answer(id, 'Somebody wins at some point', model);
    await answer(id, 'I do not know', model);
    expect(pathOf(id, CRAPS)[1]).toMatchObject({ step: 'clarify', result: "don't know" });
    expect(entryOf(id, CRAPS)).toMatchObject({ logicRight: false, case: 3, clarified: true });
    await answer(id, '1', model);
    await answer(id, '2, 4', model);
    expect(entryOf(id, CRAPS).label).toBe("case 3 (clarified) | main: don't know | what-if: right | backup: right");
  });

  it('a value with a hedge keeps the hedge rule of the value check (it is not "don\'t know")', async () => {
    const { id } = await start();
    goTo(id, CRAPS);
    await answer(id, 'maybe 1', fakeModel());
    expect(pathOf(id, CRAPS)[0].result).not.toBe("don't know");
  });

  it('an explanation with no value: the clarify question is asked as before and the step is labelled "explained, no value"', async () => {
    const { id } = await start();
    goTo(id, SPLIT);
    const model = fakeModel();
    const next = await answer(id, 'The function scans the string and cuts it at each delimiter into separate pieces', model);
    expect(pathOf(id, SPLIT)[0]).toMatchObject({ step: 'main', result: 'unclear', decidedBy: 'extracted', label: 'explained, no value' });
    expect(next.question).toBe('Can you give the exact result?');
    expect(entryOf(id, SPLIT).clarified).toBe(true);
    expect(model.kinds.extract).toBe(1);
  });

  it('a short answer with no value, or a hedge, is not "explained, no value"', async () => {
    const { id } = await start();
    goTo(id, CRAPS);
    await answer(id, 'Somebody wins at some point', fakeModel());
    expect(pathOf(id, CRAPS)[0].label).toBeUndefined();
  });
});

describe('unclear stays unclear in every final label', () => {
  const step = (name, type, result, extra = {}) => ({ step: name, type, result, ...extra });
  it('case 2: why and line unclear', () => {
    expect(a2.labelOf({ hasFollowUps: true, kind: 'logic', case: 2, clarified: false, path: [step('main', 'logic', 'right'), step('followUp1', 'debug', 'unclear'), step('followUp2', 'change', 'unclear')] })).toBe('case 2 | why: unclear | change: unclear');
  });
  it('the logic answer still unclear after the clarify is said in the label, and a skipped step stays skipped', () => {
    expect(a2.labelOf({ hasFollowUps: true, kind: 'logic', case: 4, clarified: true, path: [step('main', 'logic', 'unclear'), step('clarify', 'logic', 'unclear'), step('followUp1', 'stepQuestion', 'unclear'), step('followUp2', 'predictBuggy', null, { skipped: 'x' })] })).toBe('case 4 (clarified) | main: unclear | step: unclear | predict: skipped');
  });
  it('compile error and no code: unclear', () => {
    expect(a2.labelOf({ hasFollowUps: false, kind: 'compileError', path: [step('main', 'compile', 'unclear')] })).toBe('compile error: unclear');
    expect(a2.labelOf({ hasFollowUps: false, kind: 'logic', path: [step('main', 'logic', 'unclear')] })).toBe('no code: unclear');
  });
});

describe('a hedge is unclear, never wrong', () => {
  const HEDGES = [
    'It depends on the point number',
    'A few, it depends on how the loop is written',
    'Somebody wins at some point',
    'It depends, maybe half of them',
    'A list with the letters in it, maybe some empty ones',
  ];
  it.each(HEDGES)('"%s" is unclear without asking the model', async (text) => {
    expect(givesNoValue(text)).toBe(true);
    expect(compareValue({ kind: 'predict', expected: '1', answer: text })).toBe('unclear');
    const model = fakeModel({ decide: () => 'no' });
    const r = await checkValue({ kind: 'predict', expected: '1', question: 'q', answer: text, converseFn: model, modelId: 'm' });
    expect(r.verdict).toBe('unclear');
    expect(model.requests).toHaveLength(0);
  });

  it('an answer that gives a value is not a hedge, and the checker prompt says that no specific value is always unclear', () => {
    expect(givesNoValue('maybe 2')).toBe(false);
    expect(givesNoValue('5 or 2, they appear equally often')).toBe(false);
    expect(givesNoValue('It returns four pieces: empty, a, empty, b')).toBe(false);
    expect(CHECK_SYSTEM).toContain('ALWAYS "unclear", never "no"');
  });

  it('a hedge to the main question gets the clarify once, and a hedge to the clarify is logged as unclear and routed as logic wrong', async () => {
    const { id } = await start();
    const model = fakeModel({ decide: () => 'no' });
    const first = await answer(id, 'A few, it depends on how the loop is written', model);
    expect(first.question).toBe(formAPlan().questions[0].clarify);
    expect(pathOf(id)[0]).toMatchObject({ step: 'main', result: 'unclear', method: 'compare' });
    await answer(id, 'It depends, maybe half of them', model);
    expect(pathOf(id)[1]).toMatchObject({ step: 'clarify', result: 'unclear' });
    expect(entryOf(id)).toMatchObject({ logicRight: false, case: 4, clarified: true });
    expect(model.requests).toHaveLength(0);
  });
});

describe('case 2 judge: clear rules, decided without the model where the answer is clear', () => {
  const judge = (mode, answer, model = fakeModel({ judge: () => 'right' })) => judgeExplanation({ mode, question: 'q', code: CODE, input: 'x', theirOutput: 'y', specAnswer: 'z', answer, converseFn: model, modelId: 'm' }).then((r) => ({ r, model }));

  it('the judge prompt states the rules for "why" and for "what would you change"', () => {
    expect(JUDGE_SYSTEM).toContain('matches THEIR code and THEIR output');
    expect(JUDGE_SYSTEM).toContain('blames the compiler, the test');
    expect(JUDGE_SYSTEM).toContain('describes a change to their function that would fix the real cause');
    expect(JUDGE_SYSTEM).toContain('a line number or exact code is not needed');
    expect(JUDGE_SYSTEM).toContain('only if it points at the right place or the right problem but gives no workable change');
    expect(JUDGE_SYSTEM).not.toContain('names no specific line');
  });

  it('a why that blames the compiler or the test, or says the code is fine, is wrong', async () => {
    for (const text of ['I think the compiler or the test is wrong, my code looks fine', 'The grader has a bug', 'Nothing is wrong with my function']) {
      const { r, model } = await judge('why', text);
      expect(r).toMatchObject({ verdict: 'wrong', method: 'compare', modelUsed: false });
      expect(model.requests).toHaveLength(0);
    }
  });

  it('a "what would you change" answer in words needs no line number and no code: it goes to the model; a hedge is unclear without it', async () => {
    for (const text of ['The first line of the function, I would add a check there', 'In the loop, I would stop it halfway']) {
      const { r, model } = await judge('fix', text);
      expect(r).toMatchObject({ verdict: 'correct', method: 'model', modelUsed: true });
      expect(model.requests).toHaveLength(1);
    }
    for (const text of ['It depends, maybe I would change something', 'not sure what to change']) {
      const { r, model } = await judge('fix', text);
      expect(r).toMatchObject({ verdict: 'unclear', method: 'compare', modelUsed: false });
      expect(model.requests).toHaveLength(0);
    }
    const { r: blame } = await judge('fix', 'Nothing is wrong with my function, the test is wrong');
    expect(blame).toMatchObject({ verdict: 'wrong', modelUsed: false });
  });

  it('an answer that names a line or quotes code goes to the model, at temperature 0', async () => {
    const { r, model } = await judge('fix', 'Line 5: change `i < vec.size()` to `i < vec.size() / 2`');
    expect(r.verdict).toBe('correct');
    expect(model.requests).toHaveLength(1);
    expect(model.requests[0].temperature).toBe(0);
    const { r: why } = await judge('why', 'Because my loop goes to vec.size() so every pair is swapped twice');
    expect(why.method).toBe('model');
  });

  it('the same answer gets the same verdict every time (a deterministic judge and a model at temperature 0)', async () => {
    const seen = new Set();
    for (let i = 0; i < 3; i += 1) seen.add((await judge('fix', 'The first line of the function, I would add a check there')).r.verdict);
    expect(seen.size).toBe(1);
  });
});

describe('the final labels', () => {
  it('compile-error and logic-only questions keep their behavior: no clarify, no follow-ups, "compile error: right|wrong" and "no code: right|wrong"', async () => {
    const { id } = await start(brokenPlan());
    const model = fakeModel();
    const q2 = await answer(id, "The compiler says expected ';' before '}' token on that line", model);
    expect(entryOf(id, 0).label).toBe('compile error: right');
    expect(q2.question).toBe(brokenPlan().questions[1].text);
    const q3 = await answer(id, 'It splits at each comma, it depends how many pieces', model); // a hedge: unclear stays unclear, and no clarify for a logic-only question
    expect(entryOf(id, 1).label).toBe('no code: unclear');
    expect(pathOf(id, 1).filter((s) => s.step === 'clarify')).toHaveLength(0);
    expect(q3.question).toBe(brokenPlan().questions[2].text);
    const end = await answer(id, '1', model);
    expect(entryOf(id, 2).label).toBe('no code: right');
    expect(end).toEqual({ ended: true, status: 'completed' });
    const wrong = await start(brokenPlan());
    await answer(wrong.id, 'The function name is spelled wrong', fakeModel());
    expect(entryOf(wrong.id, 0).label).toBe('compile error: wrong');
    // unclear is never turned into wrong
    const vague = await start(brokenPlan());
    await answer(vague.id, 'I forgot something on that line, I would fix it', fakeModel({ decide: () => 'unclear' }));
    expect(entryOf(vague.id, 0).label).toBe('compile error: unclear');
  });

  it('a clarified function says so in its label', async () => {
    const { id } = await start();
    goTo(id, CRAPS);
    const model = fakeModel();
    await answer(id, 'Somebody wins at some point', model);
    await answer(id, '1', model);
    await answer(id, '1', model);
    await answer(id, '2, 4', model);
    expect(entryOf(id, CRAPS).label).toBe('case 1 (clarified) | what-if: right | backup: right');
  });

  it('a whole interview ends with a label for every function, in a fixed short form', async () => {
    const { id } = await start();
    const model = fakeModel();
    const typed = ['2', 'The loop runs to vec.size() so every pair is swapped twice', 'I would change the loop bound on line 4', '"", "a", "", "b"', '["x", "b", "c"]', '3', '1', '1', '2, 4'];
    let last;
    for (const text of typed) last = await answer(id, text, model);
    expect(last).toEqual({ ended: true, status: 'completed' });
    expect(metaOf(id).a2Log.map((e) => e.label)).toEqual(['case 2 | why: right | change: right', 'case 1 | what-if: right | what-if state: right', 'case 1 | what-if: right | backup: right']);
    expect(metaOf(id).status).toBe('completed');
  });
});

describe('what a student, an admin and a model see', () => {
  it('the student view has the question and the answers only: no case, key, private value or log', async () => {
    const { id } = await start();
    await answer(id, '5', fakeModel());
    const student = await getInterview({ userId: ADMIN, interviewId: id, isAdmin: false, now: NOW + 9000 });
    const text = JSON.stringify(student);
    ['a2Log', 'answerKey', 'material', 'left number=', 'caseMeaning', 'expectedSource'].forEach((x) => expect(text).not.toContain(x));
    expect(student.interview.code).toBe(CODE);
  });

  it('the admin view has the per-function log (case, path, label) and no plan or username', async () => {
    const { id } = await start();
    await answer(id, '2', fakeModel());
    const { interview } = await getInterview({ userId: ADMIN, interviewId: id, isAdmin: true, now: NOW + 9000 });
    expect(interview.a2).toMatchObject({ importId: IMPORT_ID });
    expect(interview.a2.questions[0]).toMatchObject({ function: 'reverseList', case: 2, caseMeaning: 'right idea, buggy code', codeRight: false });
    expect(interview.a2.questions[0].path[0]).toMatchObject({ step: 'main', result: 'right', expected: '2', expectedSource: 'spec' });
    expect(interview).not.toHaveProperty('a2Plan');
    expect(JSON.stringify(interview)).not.toContain(USERNAME);
  });

  it('no model request holds the GitHub username or the import id', async () => {
    const { id } = await start();
    const model = fakeModel();
    await answer(id, '2', model);
    await answer(id, 'The loop runs to vec.size() so every pair is swapped twice', model); // the judge of case 2 is asked
    expect(model.requests.length).toBeGreaterThan(0);
    const sent = JSON.stringify(model.requests);
    expect(sent).not.toContain(USERNAME);
    expect(sent).not.toContain(IMPORT_ID);
  });
});

describe('case 2 is the only case that shows their output and the spec answer', () => {
  it('in the plan\'s texts: only the debug question carries them', () => {
    const q = formAPlan().questions[0];
    const debug = q.cases.case2.followUp1;
    const others = [q.text, q.cases.case2.followUp2.text, q.cases.case4.followUp1.text];
    expect(debug.text).toContain(debug.theirOutput);
    expect(debug.text).toContain(debug.specAnswer);
    others.forEach((t) => { expect(t).not.toContain(debug.theirOutput); expect(t).not.toContain(debug.specAnswer); });
  });

  it('in the questions the engine asks: no other step states their output, the spec answer or a private value', async () => {
    const { id } = await start();
    const model = fakeModel();
    for (const text of ['5', '1', '1']) await answer(id, text, model); // case 4 path: step question, predict on buggy code
    const asked = pathOf(id).filter((s) => s.step !== 'main').map((s) => s.text).join(' ');
    ['[3, 5, 8]', '[8, 5, 3]'].forEach((secret) => expect(asked).not.toContain(secret));
  });
});

describe('the timer', () => {
  it('moves the deadline by the working time of the agent, like every other interview', async () => {
    const { id } = await start();
    let t = 0;
    const clock = () => { t += 1500; return t; };
    const next = await submitAnswer({ userId: ADMIN, interviewId: id, answer: '2', now: NOW + 1000, converseFn: fakeModel(), clock });
    expect(Date.parse(next.deadline) - (NOW + 20 * 60000)).toBe(1500);
    expect(metaOf(id).extraTimeMs).toBe(1500);
  });

  it('ends an interview that was answered after its deadline', async () => {
    const { id } = await start();
    const late = await submitAnswer({ userId: ADMIN, interviewId: id, answer: '2', now: NOW + 21 * 60000, converseFn: fakeModel(), clock: () => 0 });
    expect(late).toEqual({ ended: true, status: 'timed_out' });
  });
});

describe('the plan config', () => {
  it('is built from the assessment\'s setting and the plan: one theme with the main questions word for word', () => {
    const config = planConfig.buildConfig(MILESTONE.interview, formAPlan());
    expect(config).toMatchObject({ interviewOnly: true, source: 'a2-pilot', timeLimitMinutes: 20, promptVersion: 'host.a2' });
    expect(config.themes[0].mainQuestions).toEqual(formAPlan().questions.map((x) => x.text));
  });
  it('strips the GitHub username from the plan', () => {
    expect(JSON.stringify(planConfig.stripPlan(formAPlan()))).not.toContain(USERNAME);
  });
  it('routeCase', () => {
    expect([[true, true], [false, true], [true, false], [false, false], [null, true], [null, false]].map(([c, l]) => a2.routeCase(c, l))).toEqual([1, 2, 3, 4, 4, 4]);
  });
});

describe('a bare word for a string value is compared as that string, exactly', () => {
  const { compareValue } = require('../a2/check');
  test('"ax" is not "a": wrong, not unclear and not right; "a" is right', () => {
    expect(compareValue({ kind: 'tracing', expected: '"a"', answer: 'ax' })).toBe('wrong');
    expect(compareValue({ kind: 'tracing', expected: 'piece="a"', answer: 'ax' })).toBe('wrong');
    expect(compareValue({ kind: 'tracing', expected: '"a"', answer: 'a' })).toBe('correct');
    expect(compareValue({ kind: 'tracing', expected: '"ab"', answer: 'a' })).toBe('wrong');
    expect(compareValue({ kind: 'tracing', expected: '"ab"', answer: 'ab' })).toBe('correct');
    expect(compareValue({ kind: 'predict', expected: '"a", "b"', answer: 'a b' })).toBe('correct');
  });
});

describe('answers that explain around quoted pieces: the last list is the answer', () => {
  const { compareDecision, stripLead } = require('../a2/check');
  const exp1 = '"", "a"';
  const exp2 = '"", "a", "", "b"';
  const decide = (expected, answer, asked = []) => compareDecision({ kind: 'predict', expected, answer, asked });
  test('both live examples are right, decided by the final list', () => {
    expect(decide(exp1, 'hmm an empty string first and then "a"? so "", "a"')).toEqual({ verdict: 'correct', path: 'final-list' });
    expect(decide(exp2, 'the first comma gives an empty piece, then "a", then another empty one between the two commas, then "b". so "", "a", "", "b"')).toEqual({ verdict: 'correct', path: 'final-list' });
  });
  test('an explained answer whose last list is wrong is wrong', () => {
    expect(decide(exp2, 'first an empty one, then "a", then "b". so "", "a", "b"')).toEqual({ verdict: 'wrong', path: 'final-list' });
  });
  test('a self-correction is judged on the last list', () => {
    expect(decide(exp1, '"a", "b"... no wait, "", "a"')).toEqual({ verdict: 'correct', path: 'final-list' });
    expect(decide(exp1, '"", "a"... no wait, "a", "b"').verdict).toBe('wrong');
  });
  test('text after the list with no quotes and no values is ignored', () => {
    expect(decide(exp2, '"", "a", "", "b" because empty pieces count')).toEqual({ verdict: 'correct', path: 'final-list' });
  });
  test('plain values, with or without a lead, are decided as plain', () => {
    expect(decide(exp1, '"", "a"')).toEqual({ verdict: 'correct', path: 'plain' });
    expect(decide(exp1, 'it returns "", "b"')).toEqual({ verdict: 'wrong', path: 'plain' });
    expect(decide(exp1, 'same thing, "", "a"')).toEqual({ verdict: 'correct', path: 'plain' });
  });
  test('leads: the expression that was asked about is a lead, "ax" is not "a"', () => {
    expect(decide('"a"', 'current is ax', ['current'])).toEqual({ verdict: 'wrong', path: 'plain' });
    expect(decide('"a"', 'current = ax', ['current', 'current->data'])).toEqual({ verdict: 'wrong', path: 'plain' });
    expect(decide('"a"', 'it is a')).toEqual({ verdict: 'correct', path: 'plain' });
    expect(decide('"a"', 'current is a', ['current'])).toEqual({ verdict: 'correct', path: 'plain' });
    expect(decide('2', 'it returns 2')).toEqual({ verdict: 'correct', path: 'plain' });
    expect(decide('1', 'so 1')).toEqual({ verdict: 'correct', path: 'plain' });
    expect(decide('2', 'the answer is 2')).toEqual({ verdict: 'correct', path: 'plain' });
    expect(decide('2', "it's 3").verdict).toBe('wrong');
    expect(stripLead('So it would return 7', [])).toBe('7');
  });
  test('without a clear final list the model decides, compare never says wrong', () => {
    expect(decide(exp2, 'empty, a, empty, b').verdict).toBeNull();
    expect(decide(exp2, 'there are four pieces and the last of them is "b" but I am not sure about the others').verdict).toBeNull();
    expect(decide(exp2, 'so "a", "b", "c" is what I would say but "" is first').verdict).toBeNull();
    expect(decide(exp2, 'I think "", "a" and then "b').verdict).toBeNull();
  });
  test('no clear final list goes to the model: checkValue asks it and logs the path', async () => {
    const model = fakeModel();
    const r = await checkValue({ kind: 'predict', expected: exp2, question: 'q', answer: 'empty, a, empty, b', converseFn: model, modelId: 'm' });
    expect(r.method).toBe('model');
    expect(r.decidedBy).toBe('extracted');
    expect(r.modelUsed).toBe(true);
    expect(model.kinds.extract).toBe(1);
    expect(model.kinds.check).toBe(0);
  });
  test('"current is ax" is wrong without a model call, and the path is logged', async () => {
    const model = fakeModel();
    const r = await checkValue({ kind: 'predict', expected: '"a"', question: 'q', answer: 'current is ax', converseFn: model, modelId: 'm', asked: ['current', 'current'] });
    expect(r).toMatchObject({ verdict: 'wrong', method: 'compare', decidedBy: 'plain', modelUsed: false });
    expect(model.kinds.check).toBe(0);
    const live = await checkValue({ kind: 'predict', expected: exp1, question: 'q', answer: 'hmm an empty string first and then "a"? so "", "a"', converseFn: model, modelId: 'm' });
    expect(live).toMatchObject({ verdict: 'correct', method: 'compare', decidedBy: 'final-list', modelUsed: false });
  });
  test("the model gets the student's original answer, word for word, never the lead-stripped text", async () => {
    const original = 'It returns 1, the house wins on the 7';
    const wrapped = (text) => ['<student_answer>', text, '</student_answer>'].join(String.fromCharCode(10));
    const model = fakeModel();
    const r = await checkValue({ kind: 'predict', expected: '1', question: 'q', answer: original, converseFn: model, modelId: 'm' });
    expect(r.method).toBe('model');
    expect(model.requests).toHaveLength(1);
    expect(model.requests[0].messages[0].content[0].text).toContain(wrapped(original));
    expect(model.requests[0].messages[0].content[0].text).not.toContain(wrapped('1, the house wins on the 7'));
    const named = await checkValue({ kind: 'predict', expected: '"a"', question: 'q', answer: 'current is a letter that gets added to the list', converseFn: model, modelId: 'm', asked: ['current'] });
    expect(named.method).toBe('model');
    expect(model.requests[1].messages[0].content[0].text).toContain(wrapped('current is a letter that gets added to the list'));
  });
  test('a hedged answer is unclear exactly as before; one with a value in it still goes to the model', () => {
    expect(compareValue({ kind: 'predict', expected: '2', answer: 'it depends on the loop' })).toBe('unclear');
    expect(compareValue({ kind: 'predict', expected: exp1, answer: 'hmm not sure about the empty ones' })).toBe('unclear');
    expect(compareValue({ kind: 'predict', expected: '2', answer: 'maybe 2?' })).toBeNull();
  });
});

describe('value answers: the model reads, the code decides (extract.v1)', () => {
  const { validateExtraction, EXTRACT_SYSTEM, EXTRACT_PROMPT_VERSION } = require('../a2/check');
  const ask = (model, over) => checkValue({ kind: 'predict', expected: '1', question: 'What does playCraps return?', answer: 'It returns 1, the house wins on the 7', converseFn: model, modelId: 'm-test', ...over });
  const reading = (value, quote) => ({ extract: () => ({ value, quote }) });

  test('the reading 1 with the quote "It returns 1" is right, decided by extraction, with the reading stored on the step', async () => {
    const model = fakeModel(reading(1, 'It returns 1'));
    const r = await ask(model);
    expect(r).toMatchObject({ verdict: 'correct', method: 'model', decidedBy: 'extracted', modelUsed: true, quote: 'It returns 1' });
    expect(r.extraction).toMatchObject({ value: 1, quote: 'It returns 1', promptVersion: EXTRACT_PROMPT_VERSION, modelId: 'm-test', inputTokens: 12, outputTokens: 9 });
    expect(model.kinds).toMatchObject({ extract: 1, check: 0, judge: 0 });
    expect(model.requests[0].system).toBe(EXTRACT_SYSTEM);
    expect(model.requests[0].temperature).toBe(0);
  });

  test('the same answer read as 7 is wrong: the code decides, not the model', async () => {
    const r = await ask(fakeModel(reading(7, 'the 7')));
    expect(r).toMatchObject({ verdict: 'wrong', decidedBy: 'extracted' });
  });

  test('a quote that is not in the answer is rejected, retried once with the reason, and a second bad reading is unclear (extraction-rejected)', async () => {
    const model = fakeModel(reading(1, 'it gives one'));
    const r = await ask(model);
    expect(r).toMatchObject({ verdict: 'unclear', decidedBy: 'extraction-rejected' });
    expect(r.note).toMatch(/quote is not in the answer/);
    expect(model.kinds.extract).toBe(2);
    expect(model.requests[1].messages[model.requests[1].messages.length - 1].content[0].text).toMatch(/rejected: the quote is not in the answer/);
  });

  test('a first bad reading and a good second one is accepted', async () => {
    const model = fakeModel({ extract: ({ attempt }) => (attempt === 1 ? { value: 1, quote: 'not said' } : { value: 1, quote: 'It returns 1' }) });
    expect(await ask(model)).toMatchObject({ verdict: 'correct', decidedBy: 'extracted' });
    expect(model.kinds.extract).toBe(2);
  });

  test('a number that is not in the quote is rejected', async () => {
    const r = await ask(fakeModel(reading(2, 'returns 1')));
    expect(r).toMatchObject({ verdict: 'unclear', decidedBy: 'extraction-rejected' });
    expect(r.note).toMatch(/number 2 is not in the quote/);
    expect(validateExtraction({ value: 2, quote: 'two' }, 'it returns two', 'integer')).toBeNull();
    expect(validateExtraction({ value: 21, quote: 'twenty-one' }, 'it returns twenty-one', 'integer')).toBeNull();
    expect(validateExtraction({ value: 1, quote: 'returns 12' }, 'it returns 12', 'integer')).toMatch(/not in the quote/);
    expect(validateExtraction({ value: 1.5, quote: 'returns 1' }, 'it returns 1', 'integer')).toMatch(/expected type/);
    expect(validateExtraction({ value: 'x', quote: 'returns 1' }, 'it returns 1', 'integer')).toMatch(/expected type/);
  });

  test('a number written in words is read and compared', async () => {
    expect(await ask(fakeModel(reading(2, 'it returns two')), { expected: '2', answer: 'well it returns two in the end' })).toMatchObject({ verdict: 'correct', decidedBy: 'extracted' });
  });

  test('"empty, a, empty, b" read as the four pieces is right; an empty piece needs "" or the word empty/nothing/blank in the quote', async () => {
    const list = { expected: '"", "a", "", "b"', answer: 'empty, a, empty, b' };
    const r = await ask(fakeModel(reading(['', 'a', '', 'b'], 'empty, a, empty, b')), list);
    expect(r).toMatchObject({ verdict: 'correct', decidedBy: 'extracted' });
    expect(await ask(fakeModel(reading(['a', 'b'], 'empty, a, empty, b')), list)).toMatchObject({ verdict: 'wrong', decidedBy: 'extracted' });
    expect(validateExtraction({ value: ['', 'a'], quote: 'then a' }, 'first one then a', 'strings')).toMatch(/empty piece/);
    expect(validateExtraction({ value: ['', 'a'], quote: 'blank then a' }, 'blank then a', 'strings')).toBeNull();
    expect(validateExtraction({ value: ['', 'a'], quote: '"", a' }, '"", a', 'strings')).toBeNull();
    expect(validateExtraction({ value: ['z'], quote: 'a and b' }, 'a and b', 'strings')).toMatch(/piece "z"/);
  });

  test('a null reading is unclear, never right or wrong', async () => {
    const r = await ask(fakeModel(reading(null, '')));
    expect(r).toMatchObject({ verdict: 'unclear', decidedBy: 'extracted' });
    expect(r.extraction.value).toBeNull();
  });

  test('a reply that is not JSON twice, or a model that fails, is unclear and a system error', async () => {
    const bad = await ask(fakeModel({ extract: () => 'I think it is 1' }));
    expect(bad).toMatchObject({ verdict: 'unclear', decidedBy: 'extraction-error', systemError: true });
    const down = await ask(async () => { const e = new Error('down'); e.name = 'ModelUnavailableError'; throw e; });
    expect(down).toMatchObject({ verdict: 'unclear', decidedBy: 'extraction-error', systemError: true });
  });

  test('the request holds the question, the answer and the type, and never the key', async () => {
    const answer = 'well it gives back the number after doing all the work';
    const number = fakeModel();
    await checkValue({ kind: 'predict', expected: '42', question: 'What does f return for the input 5?', answer, converseFn: number, modelId: 'm' });
    const list = fakeModel();
    await checkValue({ kind: 'predict', expected: '"", "q", "", "z"', question: 'What does g return for the text in the question?', answer, converseFn: list, modelId: 'm' });
    for (const [model, keys] of [[number, ['42']], [list, ['"q"', '"z"', '"", "q"']]]) {
      expect(model.requests).toHaveLength(1);
      const sent = JSON.stringify(model.requests[0]);
      for (const key of keys) expect(sent).not.toContain(key);
      expect(sent).toContain(answer);
      expect(model.requests[0].messages[0].content[0].text).toMatch(/Expected type of the final value: (integer|list of strings)/);
    }
  });

  test('a clear answer never reaches the model, a hedge neither', async () => {
    const model = fakeModel();
    expect((await ask(model, { answer: 'so 1' })).decidedBy).toBe('plain');
    expect((await ask(model, { answer: 'it depends on the loop' })).verdict).toBe('unclear');
    expect(model.requests).toHaveLength(0);
  });

  test('the case 2 judge keeps its own prompt and rules', async () => {
    expect(JUDGE_SYSTEM).toContain('"why" answer');
    expect(EXTRACT_SYSTEM).not.toContain('"why"');
  });
});

describe('the line about quotes under string answers', () => {
  const LINE = 'Write each piece in double quotes, for example "x", "y". Write an empty piece as "".';
  const withLine = { ...formAPlan(), valueHint: LINE };
  const split = { function: 'splitString', text: 'What does splitString return?', answerKey: '"", "a", "", "b"', kind: 'logic' };
  test('questions.json holds the line and the plan builder copies it', () => {
    expect(require('../../../scripts/eval/a2/questions.json').valueHint).toBe(LINE);
    expect(require('fs').readFileSync(require('path').join(__dirname, '../../../scripts/a2-import/lib/plan-build.js'), 'utf8')).toContain('questions.valueHint');
  });
  test('string and list-of-strings answers get the line under the question, the text is unchanged; numbers do not', () => {
    const { hintFor, shownWith, mainStep, shownMain } = planConfig;
    expect(hintFor(withLine, { expected: '"", "a"', fn: 'splitString', type: 'predict' })).toBe(LINE);
    expect(hintFor(withLine, { expected: '"a"', fn: 'splitString', type: 'stepQuestion' })).toBe(LINE);
    expect(hintFor(withLine, { expected: '[]', fn: 'splitString', type: 'whatIf' })).toBe(LINE);
    expect(hintFor(withLine, { expected: '"ab"', fn: 'splitString', type: 'whatIfState' })).toBe(LINE);
    expect(hintFor(withLine, { expected: '3', fn: 'splitString', type: 'whatIfState' })).toBeNull();
    expect(hintFor(withLine, { expected: '[]', fn: 'reverseList', type: 'whatIf' })).toBeNull();
    expect(hintFor(withLine, { expected: '3', fn: 'reverseList', type: 'predict' })).toBeNull();
    expect(hintFor(withLine, { expected: 'the cause is "x"', fn: 'splitString', type: 'debug' })).toBeNull();
    expect(hintFor(formAPlan(), { expected: '"a"', fn: 'splitString', type: 'predict' })).toBeNull(); // an older plan: no line
    expect(shownWith('Q?', LINE)).toBe(`Q?\n${LINE}`);
    const step = mainStep(split, withLine);
    expect(step.text).toBe(split.text);
    expect(step.hint).toBe(LINE);
    expect(shownMain(withLine, split)).toBe(`${split.text}\n${LINE}`);
    expect(mainStep(split, formAPlan()).hint).toBeUndefined();
  });
});

describe('the two match flags on every value answer', () => {
  const SPLIT_WHATIF = { specAnswer: '["a", "b", "c"]', theirCode: { input: 'the string "a,b,c" with delimiter \',\'', output: '["a", "b", "c"]', status: 'ok', spec: '["a", "b", "c"]' } };
  const planWithSpec = () => {
    const plan = formAPlan();
    Object.assign(plan.questions[1].cases.case1.followUp1, SPLIT_WHATIF);
    return plan;
  };
  const stepPlan = () => {
    const plan = formAPlan();
    plan.questions[2] = { ...crapsQuestion({ codeRight: null }), index: 3 };
    plan.questions[2].cases.case1 = { available: false, reason: 'no safe input was run' };
    plan.questions[2].cases.case3 = { available: false, reason: 'x' };
    plan.questions[2].cases.case4 = {
      available: true,
      followUp1: { type: 'stepQuestion', input: { cmd: 'playCraps 2 2 3 4', display: 'the dice values {2, 2, 3, 4}' }, text: 'For the dice values {2, 2, 3, 4}, what is the sum of the first two dice, and does that end the game, or set a point?', answerKey: '4, point', answerType: 'logic', compare: 'craps', answerParts: { sum: 4, outcome: 'point' }, theirCode: { input: 'the dice values {2, 2, 3, 4}', output: '1', status: 'ok', spec: '1' } },
      followUp2: { type: 'predictBuggy', unavailable: 'no safe input was run', needsManual: true },
    };
    return plan;
  };

  it('the main question: matches the spec key and what their code gives on the main input; the plan\'s run is stored on the step', async () => {
    const { id } = await start();
    goTo(id, SPLIT);
    const model = fakeModel();
    await answer(id, '"", "a", "", "b"', model);
    expect(pathOf(id, SPLIT)[0]).toMatchObject({ result: 'right', matchesSpec: 'yes', matchesCode: 'yes', theirCode: { output: '["", "a", "", "b"]', status: 'ok', spec: '["", "a", "", "b"]' } });
    const wrong = await start();
    goTo(wrong.id, SPLIT);
    await answer(wrong.id, '"a", "b"', model);
    expect(pathOf(wrong.id, SPLIT)[0]).toMatchObject({ result: 'wrong', matchesSpec: 'no', matchesCode: 'no' });
  });

  it('a count that cannot be compared with their code (swaps) gets matchesSpec only; the plan\'s run is still shown', async () => {
    const { id } = await start();
    await answer(id, '2', fakeModel());
    expect(pathOf(id)[0]).toMatchObject({ result: 'right', matchesSpec: 'yes', theirCode: { output: '[1, 2, 3, 4, 5]' } });
    expect(pathOf(id)[0]).not.toHaveProperty('matchesCode');
  });

  it('their code can differ from the spec: a student who gives the spec answer matches the spec and not their code', async () => {
    const plan = formAPlan();
    plan.questions[2].theirCode = { input: 'the dice values {2, 2, 3, 4}', output: '2', status: 'ok', spec: '1' };
    const { id } = await start(plan);
    goTo(id, CRAPS);
    await answer(id, '1', fakeModel());
    expect(pathOf(id, CRAPS)[0]).toMatchObject({ result: 'right', matchesSpec: 'yes', matchesCode: 'no' });
  });

  it('a crashed or timed-out run gives no value to compare with: matchesSpec only', async () => {
    const plan = formAPlan();
    plan.questions[2].theirCode = { input: 'the dice values {2, 2, 3, 4}', output: null, status: 'crashed', spec: '1' };
    const { id } = await start(plan);
    goTo(id, CRAPS);
    await answer(id, '1', fakeModel());
    expect(pathOf(id, CRAPS)[0]).toMatchObject({ matchesSpec: 'yes', theirCode: { status: 'crashed' } });
    expect(pathOf(id, CRAPS)[0]).not.toHaveProperty('matchesCode');
  });

  it('"I don\'t know", a hedge and an explanation with no value show both flags as "no value"', async () => {
    const model = fakeModel();
    for (const text of ["I don't know", 'A list with the letters in it, maybe some empty ones', 'The function scans the string and cuts it at each delimiter into separate pieces']) {
      const { id } = await start();
      goTo(id, SPLIT);
      await answer(id, text, model);
      expect(pathOf(id, SPLIT)[0]).toMatchObject({ matchesSpec: 'no value', matchesCode: 'no value' });
    }
  });

  it('what-if output: matchesCode is the check (the changed code), matchesSpec says whether they gave the spec answer for the input instead; "it stays the same" is the value before the change', async () => {
    const model = fakeModel();
    const run = async (typed) => {
      const { id } = await start(planWithSpec());
      goTo(id, SPLIT);
      await answer(id, '"", "a", "", "b"', model);
      await answer(id, typed, model);
      return pathOf(id, SPLIT)[1];
    };
    expect(await run('["x", "b", "c"]')).toMatchObject({ result: 'right', matchesCode: 'yes', matchesSpec: 'no', specAnswer: '["a", "b", "c"]' });
    expect(await run('["a", "b", "c"]')).toMatchObject({ result: 'wrong', matchesCode: 'no', matchesSpec: 'yes' });
    expect(await run('It would stay the same')).toMatchObject({ result: 'wrong', matchesCode: 'no', matchesSpec: 'yes' });
    expect(await run("I don't know")).toMatchObject({ result: "don't know", matchesCode: 'no value', matchesSpec: 'no value' });
  });

  it('what-if state: only matchesCode (a variable at a stop has no spec value)', async () => {
    const { id } = await start(planWithSpec());
    goTo(id, SPLIT);
    const model = fakeModel();
    await answer(id, '"", "a", "", "b"', model);
    await answer(id, '["x", "b", "c"]', model);
    await answer(id, 'start is 3', model);
    expect(pathOf(id, SPLIT)[2]).toMatchObject({ type: 'whatIfState', result: 'right', matchesCode: 'yes' });
    expect(pathOf(id, SPLIT)[2]).not.toHaveProperty('matchesSpec');
  });

  it('predict on buggy code: matchesCode is what their code returns, matchesSpec the spec answer for the same input', async () => {
    const plan = formAPlan();
    Object.assign(plan.questions[0].cases.case4.followUp2, { specAnswer: '[8, 5, 3]' });
    const { id } = await start(plan);
    const model = fakeModel();
    await answer(id, '5', model);
    await answer(id, '5 4 3 2 1', model);
    await answer(id, '[8, 5, 3]', model);
    expect(pathOf(id)[2]).toMatchObject({ type: 'predictBuggy', result: 'wrong', matchesCode: 'no', matchesSpec: 'yes' });
  });

  it('the step question of case 4 is graded against the spec: matchesSpec only; on playCraps the sum and win / lose / point are compared in plain code', async () => {
    const cases = [
      ['4, point', 'right', 'yes'], ['The sum is 4 and it sets a point', 'right', 'yes'], ['5 and point', 'wrong', 'no'], ['4, the player wins', 'wrong', 'no'],
      ['point', 'partly', 'no'], ["I don't know", "don't know", 'no value'], ['It depends how the dice fall', 'unclear', 'no value'],
    ];
    for (const [typed, result, flag] of cases) {
      const { id } = await start(stepPlan());
      goTo(id, CRAPS);
      const model = fakeModel();
      await answer(id, '1', model); // logic right, no safe code: case 4 path
      await answer(id, typed, model);
      const step = pathOf(id, CRAPS)[1];
      expect(step).toMatchObject({ type: 'stepQuestion', expected: '4, point', expectedSource: 'spec', result, matchesSpec: flag });
      expect(step).not.toHaveProperty('matchesCode');
      expect(model.requests).toHaveLength(0);
      expect(step.hint).toBeUndefined(); // the line about quotes is for string answers
    }
  });

  it('no flags on a compile-error answer, a "why" or a "what would you change" answer', async () => {
    const { id } = await start(brokenPlan());
    await answer(id, 'the semicolon is missing', fakeModel());
    expect(pathOf(id)[0]).not.toHaveProperty('matchesSpec');
    expect(pathOf(id)[0]).not.toHaveProperty('matchesCode');
    const two = await start();
    await answer(two.id, '2', fakeModel());
    await answer(two.id, 'The loop runs to vec.size() so every pair is swapped twice', fakeModel());
    expect(pathOf(two.id)[1]).not.toHaveProperty('matchesSpec');
    expect(pathOf(two.id)[1]).toHaveProperty('theirOutput');
  });

  it('matchFlags: an answer the plain comparison cannot read for the second target is read by the model once; a missing target gives no flag', async () => {
    const model = fakeModel();
    const out = await matchFlags({ answer: 'The mode is 2 I think', checked: { verdict: 'correct' }, targets: { spec: '2', code: '3' }, question: 'q', converseFn: model, modelId: 'm' });
    expect(out.flags).toEqual({ matchesSpec: 'yes', matchesCode: 'no' });
    expect(model.kinds.extract).toBe(1);
    const none = await matchFlags({ answer: '2', checked: { verdict: 'correct' }, targets: { spec: '2', code: null }, question: 'q', converseFn: model, modelId: 'm' });
    expect(none.flags).toEqual({ matchesSpec: 'yes' });
    expect((await matchFlags({ answer: '2', checked: {}, targets: {}, question: 'q', converseFn: model, modelId: 'm' })).flags).toEqual({});
  });

  it('checkCraps: both parts right is right, a wrong part is wrong, one part right and the other missing is partly, none is unclear', () => {
    const expected = { sum: 4, outcome: 'point' };
    const verdict = (answer, e = expected) => checkCraps({ expected: e, answer }).verdict;
    expect([verdict('4, point'), verdict('2 + 2 = four, it does not end the game'), verdict('5, point'), verdict('4, win'), verdict('4'), verdict('it sets a point'), verdict('no idea')]).toEqual(['correct', 'correct', 'wrong', 'wrong', 'partly', 'partly', 'unclear']);
    expect([verdict('7, the house loses', { sum: 7, outcome: 'win' }), verdict('7, the house wins', { sum: 7, outcome: 'win' }), verdict('2, craps, the player loses', { sum: 2, outcome: 'lose' })]).toEqual(['correct', 'wrong', 'correct']);
  });
});

describe('the backup questions (a follow-up the plan marks needs-manual is not skipped)', () => {
  const MANUAL = (type) => ({ type, unavailable: 'no loop line of the function holds a variable that carries state', needsManual: true });
  const LINE = 'Write each piece in double quotes, for example "x", "y". Write an empty piece as "".';
  const BACKUP_TEXT = {
    'playCraps B1': 'Inside playCraps, the loop is for (int i = 2; i < rolls.size(); i += 2). For a vector of size 6, which values does i take?',
    'playCraps B2': 'Inside playCraps, sum is an int holding 7. What is sum / 2?',
    'splitString B1': 'Inside splitString, str is "abcdefg". What does str.substr(2, 3) return?',
    'splitString B2': 'Inside splitString, str is "ab,cd,e". What does str.find(\',\') return?',
  };
  const bothManual = () => {
    const plan = formAPlan();
    plan.questions[2].cases.case1 = { available: true, followUp1: MANUAL('whatIf'), followUp2: MANUAL('whatIfState') };
    return plan;
  };
  const splitFirstManual = (extra = {}) => {
    const plan = { ...formAPlan(), ...extra };
    plan.questions[1].cases.case1.followUp1 = MANUAL('whatIf');
    return plan;
  };
  const steps = (id, index) => pathOf(id, index).filter((s) => s.step.startsWith('followUp'));

  it('the backups in questions.json are the ones the engine reads, with the keys of the design', () => {
    const fromJson = require('../../../scripts/eval/a2/questions.json').backupQuestions;
    expect(require('../a2/assets/backups.json')).toEqual(fromJson);
    const keys = Object.fromEntries(Object.entries(fromJson).map(([fn, list]) => [fn, list.map((b) => `${b.id}:${b.key}`)]));
    expect(keys).toEqual({
      reverseList: ['B1:[1, 2, 3]', 'B2:[99, 2, 3]'],
      splitString: ['B1:"cde"', 'B2:2'],
      playCraps: ['B1:2, 4', 'B2:3'],
      mode: ['B1:2', 'B2:0'],
    });
    expect(fromJson.reverseList[0].question).toBe('Suppose reverseList were declared void reverseList(vector<int> vec), without the &. You call it on a vector holding {1, 2, 3}, then print that vector. What is printed?');
    expect(fromJson.mode[1].question).toBe('vector<int> counts(5); What is counts[3] before anything is assigned?');
    expect(planConfig.PLAN_VERSION).toBe(5);
  });

  it('a function with both follow-ups needs-manual gets B1 then B2, and the label says backup', async () => {
    const { id, runBatch } = await start(bothManual());
    goTo(id, CRAPS);
    const model = fakeModel();
    const runsBefore = runBatch.calls.length;
    const first = await answer(id, '1', model); // logic right: case 1
    expect(first.question).toBe(BACKUP_TEXT['playCraps B1']);
    const second = await answer(id, '2, 4', model);
    expect(second.question).toBe(BACKUP_TEXT['playCraps B2']);
    const last = await answer(id, '3', model);
    expect(last).toEqual({ ended: true, status: 'completed' });
    expect(steps(id, CRAPS)).toMatchObject([
      { step: 'followUp1', type: 'backup', backupId: 'B1', kind: 'concept', expected: '2, 4', expectedSource: 'key', result: 'right', matchesKey: 'yes' },
      { step: 'followUp2', type: 'backup', backupId: 'B2', kind: 'concept', expected: '3', expectedSource: 'key', result: 'right', matchesKey: 'yes' },
    ]);
    expect(entryOf(id, CRAPS).label).toBe('case 1 | backup: right | backup: right');
    expect(runBatch.calls.length).toBe(runsBefore); // no code runs for a backup
    expect(model.requests).toHaveLength(0);
  });

  it('a function with one needs-manual slot gets B1 in that slot, in order with the real question', async () => {
    const { id } = await start(splitFirstManual());
    goTo(id, SPLIT);
    const model = fakeModel();
    const first = await answer(id, '"", "a", "", "b"', model);
    expect(first.question).toBe(BACKUP_TEXT['splitString B1']);
    const second = await answer(id, '"cde"', model);
    expect(second.question).toContain('You put a breakpoint on line 14'); // follow-up 2, the real what-if state question
    await answer(id, '3', model);
    expect(steps(id, SPLIT).map((s) => [s.step, s.type, s.backupId])).toEqual([['followUp1', 'backup', 'B1'], ['followUp2', 'whatIfState', undefined]]);
    expect(entryOf(id, SPLIT).label).toBe('case 1 | backup: right | what-if state: right');
  });

  it('a function whose follow-ups are both prepared gets no backup, and the plan holds none', async () => {
    const { id } = await start();
    goTo(id, SPLIT);
    const model = fakeModel();
    await answer(id, '"", "a", "", "b"', model);
    await answer(id, '["x", "b", "c"]', model);
    await answer(id, '3', model);
    expect(steps(id, SPLIT).some((s) => s.type === 'backup')).toBe(false);
    expect(JSON.stringify(metaOf(id).a2Plan)).not.toMatch(/backup|substr/);
  });

  it('right, wrong, "don\'t know", unclear and explained-without-value answers are handled like any value answer; "matches key" is the only flag', async () => {
    const cases = [
      ['"cde"', 'right', 'yes'], ['cde', 'right', 'yes'], ['It returns "cde"', 'right', 'yes'], ['"cd"', 'wrong', 'no'], ['"cdefg"', 'wrong', 'no'],
      ["I don't know", "don't know", 'no value'], ['It depends how it is called', 'unclear', 'no value'],
    ];
    for (const [typed, result, flag] of cases) {
      const { id } = await start(splitFirstManual());
      goTo(id, SPLIT);
      const model = fakeModel();
      await answer(id, '"", "a", "", "b"', model);
      const second = await answer(id, typed, model);
      const step = pathOf(id, SPLIT)[1];
      expect(step).toMatchObject({ type: 'backup', expected: '"cde"', result, matchesKey: flag });
      expect(step).not.toHaveProperty('matchesSpec');
      expect(step).not.toHaveProperty('matchesCode');
      expect(second.question).toContain('You put a breakpoint on line 14'); // no clarify, no follow-up of its own: the next slot follows
    }
    const { id } = await start(splitFirstManual());
    goTo(id, SPLIT);
    await answer(id, '"", "a", "", "b"', fakeModel());
    await answer(id, 'The function cuts a part out of the string and gives that part back', fakeModel());
    expect(pathOf(id, SPLIT)[1]).toMatchObject({ result: 'unclear', label: 'explained, no value', matchesKey: 'no value' });
  });

  it('a number or list key is compared with the plain comparison and the reader, the same as other value answers', async () => {
    const model = fakeModel();
    for (const [typed, result] of [['2 and 4', 'right'], ['2, 4', 'right'], ['i is 2, then 4', 'right'], ['2, 3, 4', 'wrong'], ['3, 5', 'wrong']]) {
      const { id } = await start(bothManual());
      goTo(id, CRAPS);
      await answer(id, '1', model);
      await answer(id, typed, model);
      expect(steps(id, CRAPS)[0]).toMatchObject({ backupId: 'B1', result });
    }
  });

  it('the quoting line is shown under a string backup and not under a number one', async () => {
    const { id } = await start(splitFirstManual({ valueHint: LINE }));
    goTo(id, SPLIT);
    const first = await answer(id, '"", "a", "", "b"', fakeModel());
    expect(first.question).toBe(`${BACKUP_TEXT['splitString B1']}\n${LINE}`);
    expect(pathOf(id, SPLIT)[1]).toMatchObject({ text: BACKUP_TEXT['splitString B1'], hint: LINE });
    const numbers = await start({ ...bothManual(), valueHint: LINE });
    goTo(numbers.id, CRAPS);
    const q = await answer(numbers.id, '1', fakeModel());
    expect(q.question).toBe(BACKUP_TEXT['playCraps B1']);
  });

  it('the same backup is never asked twice to one student: a second slot of the same function gets the next one', async () => {
    const plan = splitFirstManual();
    const second = JSON.parse(JSON.stringify(plan.questions[1]));
    second.index = 3;
    plan.questions = [plan.questions[1], second];
    plan.questions[0].index = 1;
    plan.questions[1].index = 2;
    const { id } = await start(plan);
    const model = fakeModel();
    await answer(id, '"", "a", "", "b"', model);
    await answer(id, '"cde"', model);
    const next = await answer(id, '3', model); // the state question of the first copy
    expect(next.question).toBe(plan.questions[1].text);
    const b2 = await answer(id, '"", "a", "", "b"', model);
    expect(b2.question).toBe(BACKUP_TEXT['splitString B2']);
    await answer(id, '2', model);
    await answer(id, '3', model);
    expect(steps(id, 1)[0]).toMatchObject({ type: 'backup', backupId: 'B2', result: 'right' });
    expect(entryOf(id, 1).label).toBe('case 1 | backup: right | what-if state: right');
  });

  it('when a function has no backup left the slot is skipped as before', async () => {
    const plan = bothManual();
    const taken = JSON.parse(JSON.stringify(plan.questions[2]));
    taken.index = 4;
    plan.questions = [plan.questions[2], taken];
    plan.questions[0].index = 1;
    plan.questions[1].index = 2;
    const { id } = await start(plan);
    const model = fakeModel();
    await answer(id, '1', model);
    await answer(id, '2, 4', model);
    await answer(id, '3', model); // both craps backups used in the first copy
    const q = await answer(id, '1', model);
    expect(q).toEqual({ ended: true, status: 'completed' });
    expect(steps(id, 1)).toHaveLength(0);
  });
});

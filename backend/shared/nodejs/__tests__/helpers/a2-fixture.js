// A small made-up plan (version 4, the case design), record and student code for the A2 tests (no real student data; the shape is what plan.js
// stores on a record). reverseList: their code is wrong (cases 2 and 4). splitString and playCraps: their code is right (cases 1 and 3).
const IMPORT_ID = '0b6f2c1e-3d4a-4e5b-8c7d-9a1b2c3d4e5f';
const USERNAME = 'fixtureuser99';

const CODE = [
  '#include "functions.h"', // 1
  '', // 2
  'void reverseList(vector<int>& vec) {', // 3
  '    for (size_t i = 0; i < vec.size(); i++) {', // 4
  '        swap(vec[i], vec[vec.size() - 1 - i]);', // 5
  '    }', // 6
  '}', // 7
  '', // 8
  'vector<string> splitString(string str, char delim) {', // 9
  '    vector<string> parts;', // 10
  '    size_t start = 0;', // 11
  '    size_t pos = str.find(delim);', // 12
  '    while (pos != string::npos) {', // 13
  '        parts.push_back(str.substr(start, pos - start));', // 14
  '        start = pos + 1;', // 15
  '        pos = str.find(delim, start);', // 16
  '    }', // 17
  '    parts.push_back(str.substr(start));', // 18
  '    return parts;', // 19
  '}', // 20
  '', // 21
  'int playCraps(const vector<int>& rolls) {', // 22
  '    return rolls.empty() ? -1 : 1;', // 23
  '}', // 24
  '',
].join('\n');

const REV_MAIN = { cmd: 'reverseList 1 2 3 4 5', display: 'the vector {1, 2, 3, 4, 5}' };
const SPLIT_MAIN = { cmd: 'splitString , ,a,,b', display: 'the string ",a,,b" with delimiter \',\'' };
const SPLIT_STD = { cmd: 'splitString , a,b,c', display: 'the string "a,b,c" with delimiter \',\'' };
const CRAPS_MAIN = { cmd: 'playCraps 2 2 3 4', display: 'the dice values {2, 2, 3, 4}' };
const CRAPS_STD = { cmd: 'playCraps 2 2 1 2 3 4', display: 'the dice values {2, 2, 1, 2, 3, 4}' };
const REV_BAD = { cmd: 'reverseList 3 5 8', display: 'the vector {3, 5, 8}' };

const mainQ = (fn, text, key, mainInput, extra) => ({ slot: fn, function: fn, kind: 'logic', text, answerKey: key, answerType: 'logic', mainInput, clarify: 'Can you give the exact result?', followUps: true, ...extra });
const none = (reason) => ({ available: false, reason });

function reverseQuestion() {
  return mainQ('reverseList', 'To reverse {1, 2, 3, 4, 5} in place, how many swaps are needed?', '2', REV_MAIN, {
    codeRight: false, codeRightChecked: 7, codeRightFailing: [REV_BAD.cmd], codeComparable: false,
    theirCode: { input: REV_MAIN.display, output: '[1, 2, 3, 4, 5]', status: 'ok', spec: '[5, 4, 3, 2, 1]' },
    cases: {
      case1: none('their code is wrong for this function (cases 2 and 4 apply)'),
      case2: {
        available: true,
        followUp1: { type: 'debug', input: REV_BAD, theirOutput: '[3, 5, 8]', specAnswer: '[8, 5, 3]', answerType: 'code', targeted: true, bug: 'v03', text: 'Your reverseList returns [3, 5, 8] for the vector {3, 5, 8}. Why does it give that instead of [8, 5, 3]?' },
        followUp2: { type: 'change', text: 'What would you change in your code so it gives the right answer? Explain in words. You do not need to write code.', answerType: 'code' },
      },
      case3: none('their code is wrong for this function (cases 2 and 4 apply)'),
      case4: {
        available: true,
        followUp1: { type: 'stepQuestion', input: REV_MAIN, text: 'Start with the vector {1, 2, 3, 4, 5}. Swap the first and last values, then swap the second and second-to-last values. What does the list look like now?', answerKey: '[5, 4, 3, 2, 1]', answerType: 'logic', compare: 'value', theirCode: { input: REV_MAIN.display, output: '[1, 2, 3, 4, 5]', status: 'ok', spec: '[5, 4, 3, 2, 1]' } },
        followUp2: { type: 'predictBuggy', input: REV_BAD, text: 'What would the vector hold after your reverseList runs on the vector {3, 5, 8}? This question is about how your code behaves, not what the assignment asks for.', answer: '[3, 5, 8]', specAnswer: '[8, 5, 3]', answerType: 'code' },
      },
    },
  });
}

function splitQuestion() {
  return mainQ('splitString', 'What does splitString return for ",a,,b" with delimiter \',\'?', '"", "a", "", "b"', SPLIT_MAIN, {
    codeRight: true, codeRightChecked: 5, codeRightFailing: [], codeComparable: true,
    theirCode: { input: SPLIT_MAIN.display, output: '["", "a", "", "b"]', status: 'ok', spec: '["", "a", "", "b"]' },
    cases: {
      case1: {
        available: true,
        followUp1: { type: 'whatIf', input: SPLIT_STD, line: 11, find: '0', replace: '1', oldLine: 'size_t start = 0;', newLine: 'size_t start = 1;', text: 'Suppose line 11 of your splitString were changed from `size_t start = 0;` to `size_t start = 1;`. With that change, what would your splitString return for the string "a,b,c" with delimiter \',\'?', answer: '["x", "b", "c"]', answerType: 'code', theirOutputBeforeTheChange: '["a", "b", "c"]' },
        followUp2: { type: 'whatIfState', input: SPLIT_STD, line: 15, find: '+ 1', replace: '+ 2', oldLine: 'start = pos + 1;', newLine: 'start = pos + 2;', breakpoint: 14, expression: 'start', label: 'start', k: 2, totalStops: 2, text: 'Suppose line 15 of your splitString were changed from `start = pos + 1;` to `start = pos + 2;`. You put a breakpoint on line 14 and run the changed splitString on the string "a,b,c" with delimiter \',\'. When it stops for the 2nd time, what is start?', answer: '3', answerType: 'code', valueBeforeTheChange: '2' },
      },
      case2: none('their code is right for this function (cases 1 and 3 apply)'),
      case3: {
        available: true,
        followUp1: { type: 'whatIf', input: SPLIT_MAIN, line: 11, find: '0', replace: '1', oldLine: 'size_t start = 0;', newLine: 'size_t start = 1;', text: 'Suppose line 11 of your splitString were changed from `size_t start = 0;` to `size_t start = 1;`. With that change, what would your splitString return for the string ",a,,b" with delimiter \',\'?', answer: '["a", "", "b"]', answerType: 'code', theirOutputBeforeTheChange: '["", "a", "", "b"]' },
        followUp2: { type: 'whatIfState', input: SPLIT_MAIN, line: 11, find: '0', replace: '1', oldLine: 'size_t start = 0;', newLine: 'size_t start = 1;', sameChangeAsFollowUp1: true, breakpoint: 14, expression: 'start', label: 'start', k: 2, totalStops: 3, text: 'Suppose line 11 of your splitString were changed from `size_t start = 0;` to `size_t start = 1;`. You put a breakpoint on line 14 and run the changed splitString on the string ",a,,b" with delimiter \',\'. When it stops for the 2nd time, what is start?', answer: '3', answerType: 'code', valueBeforeTheChange: '1' },
      },
      case4: none('their code is right for this function (cases 1 and 3 apply)'),
    },
  });
}

function crapsQuestion(over = {}) {
  return mainQ('playCraps', 'What does playCraps return for {2, 2, 3, 4}?', '1', CRAPS_MAIN, {
    codeRight: true, codeRightChecked: 7, codeRightFailing: [], codeComparable: true,
    theirCode: { input: CRAPS_MAIN.display, output: '1', status: 'ok', spec: '1' },
    cases: {
      case1: {
        available: true,
        followUp1: { type: 'whatIf', input: CRAPS_STD, line: 23, find: '-1', replace: '-2', oldLine: 'return rolls.empty() ? -1 : 1;', newLine: 'return rolls.empty() ? -2 : 1;', text: 'Suppose line 23 of your playCraps were changed from `return rolls.empty() ? -1 : 1;` to `return rolls.empty() ? -2 : 1;`. With that change, what would your playCraps return for the dice values {2, 2, 1, 2, 3, 4}?', answer: '1', answerType: 'code', theirOutputBeforeTheChange: '1' },
        followUp2: { type: 'whatIfState', unavailable: 'no loop line of the function holds a variable that carries state from one iteration to the next', needsManual: true },
      },
      case2: none('their code is right for this function (cases 1 and 3 apply)'),
      case3: {
        available: true,
        followUp1: { type: 'whatIf', input: CRAPS_MAIN, line: 23, find: '-1', replace: '-2', oldLine: 'return rolls.empty() ? -1 : 1;', newLine: 'return rolls.empty() ? -2 : 1;', text: 'Suppose line 23 of your playCraps were changed from `return rolls.empty() ? -1 : 1;` to `return rolls.empty() ? -2 : 1;`. With that change, what would your playCraps return for the dice values {2, 2, 3, 4}?', answer: '1', answerType: 'code', theirOutputBeforeTheChange: '1' },
        followUp2: { type: 'whatIfState', unavailable: 'no loop line of the function holds a variable that carries state from one iteration to the next', needsManual: true },
      },
      case4: none('their code is right for this function (cases 1 and 3 apply)'),
    },
    ...over,
  });
}

/** The plan of a student with three functions: reverseList code wrong, splitString and playCraps code right. */
function formAPlan() {
  const questions = [reverseQuestion(), splitQuestion(), crapsQuestion()].map((q, i) => ({ ...q, index: i + 1 }));
  return {
    version: 5, importId: IMPORT_ID, githubUsername: USERNAME, status: 'ok', notes: [], log: [], questions,
    referenceAnswers: {},
  };
}

/** A student whose reverseList does not compile (compile-error question) and whose other two functions have no code to ask about. */
function brokenPlan() {
  const noCode = (fn, text, key) => ({ ...mainQ(fn, text, key, { cmd: 'x', display: 'x' }, { codeRight: null, followUps: false, reason: 'no interview function compiles: logic question only' }), cases: null });
  return {
    version: 5, importId: IMPORT_ID, githubUsername: USERNAME, status: 'nothing_compiles', notes: [], log: [],
    questions: [
      { slot: 'reverseList', function: 'reverseList', kind: 'compileError', text: "Your reverseList doesn't compile. The compiler points to line 6. What is wrong on that line, and how would you fix it?", line: 6, answerKey: "expected ';' before '}' token", answerType: 'compile', cases: null, followUps: false, index: 1 },
      { ...noCode('splitString', 'What does splitString return for ",a,,b" with delimiter \',\'?', '"", "a", "", "b"'), index: 2 },
      { ...noCode('playCraps', 'What does playCraps return for {2, 2, 3, 4}?', '1'), index: 3 },
    ],
    referenceAnswers: {},
  };
}

const okRecord = (plan = formAPlan()) => ({
  importId: IMPORT_ID,
  githubUsername: USERNAME,
  status: plan.status,
  headerUsed: 'official',
  functions: { reverseList: { present: true }, splitString: { present: true }, playCraps: { present: true }, mode: { present: false } },
  plan: JSON.parse(JSON.stringify(plan)),
});

const MILESTONE = {
  milestoneId: 'milestone_a2',
  title: 'Code Interview',
  language: 'cpp',
  timeLimit: 5000,
  memoryLimit: 256000,
  interview: { enabled: true, interviewOnly: true, source: 'a2-pilot', timeLimitMinutes: 20, maxFollowUpsPerMainQuestion: 1, promptVersion: 'host.a2', themes: [] },
};

/**
 * What the fixture student's code prints on the planned inputs (`plain`), what the changed copies print (`changed`, for the runs whose source
 * `changedWhen` recognises) and the stops of a trace of a changed copy (`stops`: "name=value" texts).
 */
const RUNTIME = {
  plain: {
    'reverseList 3 5 8': '[3, 5, 8]',
    'reverseList 1 2 3 4 5': '[1, 2, 3, 4, 5]',
    'splitString , a,b,c': '["a", "b", "c"]',
    'splitString , ,a,,b': '["", "a", "", "b"]',
    'playCraps 2 2 1 2 3 4': '1',
    'playCraps 2 2 3 4': '1',
  },
  stops: {
    'splitString , a,b,c': ['start=0', 'start=3'],
    'splitString , ,a,,b': ['start=1', 'start=3', 'start=4'],
  },
  changed: { 'splitString , a,b,c': '["x", "b", "c"]', 'splitString , ,a,,b': '["a", "", "b"]', 'playCraps 2 2 1 2 3 4': '1', 'playCraps 2 2 3 4': '1' },
};

module.exports = { IMPORT_ID, USERNAME, CODE, formAPlan, brokenPlan, crapsQuestion, okRecord, MILESTONE, RUNTIME, REV_BAD, SPLIT_MAIN };

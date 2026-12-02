#!/usr/bin/env node
// Writes the SCRIPTED ANSWERS for the fake students: what a student would type at each step of the interview, with the check result the
// engine should give and what should be asked next. They are for a person to read first; nothing here runs them through anything.
//
//   node scripts/a2-import/scripted-answers.js [--plans D:/a2-pilot-test/plans] [--out D:/a2-pilot-test/scripted]
//
// Reads the plans (plan.js) and writes scripted-answers.md and scripted-answers.json to --out. Both hold the fake students' own code
// answers, so they are written OUTSIDE the repo only (the script refuses a folder inside it).
//
// Coverage: for every function, each case (1 to 4) that the fake students' code allows gets at least two scripted paths, and the unclear
// path (a vague answer, then "Can you give the exact result?") at least two. Two more kinds per function: "I don't know" (no clarify question,
// counted as not right, the label says so) and an explained answer with no value (the clarify question, the step says "explained, no value"). A path is one main answer and the follow-ups that follow it.
// Case 1 and 3 need a student whose code is right for that function; cases 2 and 4 one whose code is wrong.
const fs = require('fs');
const os = require('os');
const path = require('path');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const BASE = process.platform === 'win32' ? 'D:/a2-pilot-test' : path.join(os.tmpdir(), 'a2-pilot-test');
const A2 = path.join(__dirname, '..', 'eval', 'a2');
const git = require('./lib/git');
const { caseTwoAnswers, compileAnswer } = require('./lib/right-answers');
const planConfig = require('../../shared/nodejs/a2/plan-config');
const BACKUPS = require('../eval/a2/questions.json').backupQuestions;

/** A question as the student sees it: the text and, for a string or list-of-strings answer, the line about quotes under it (when the plan has it). */
const shown = (plan, text, expected, fn, type) => planConfig.shownWith(text, planConfig.hintFor(plan, { expected, fn, type }));

/** The student's functions.cpp (from the dry-run records and the repos in BASE), or null when they are not there: the answers then fall back to generic text. */
let outRecords = null;
function codeOf(plan) {
  try {
    if (!outRecords) {
      outRecords = new Map();
      for (const f of fs.readdirSync(`${BASE}/out`).filter((name) => name.endsWith('.json'))) {
        const parsed = JSON.parse(fs.readFileSync(`${BASE}/out/${f}`, 'utf8'));
        const record = parsed.record || parsed;
        if (record.githubUsername && record.commitHash) outRecords.set(record.githubUsername, record);
      }
    }
    const record = outRecords.get(plan.githubUsername);
    return record ? git.showFile(path.join(`${BASE}/repos`, `assignment-02-${plan.githubUsername}`), record.commitHash, 'functions.cpp') : null;
  } catch {
    return null;
  }
}
const insideRepo = (p) => { const rel = path.relative(REPO_ROOT, path.resolve(p)); return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel)); };

// ---- what a student might type ----------------------------------------------------------------------------------------------------

/** The main logic answer in three formats (right) and the wrong ones, per function. `key` is the plan's answer key. */
/** What a student types who does not know. */
const DONT_KNOW = ["I don't know", 'no idea', "I'm not sure", 'not sure about the exact answer'];

const LOGIC = {
  reverseList: {
    right: (key) => [key, `It needs ${key} swaps: the outer pair and then the next pair`, `${key} I think`],
    wrong: () => ['5', 'I would say 4 swaps, one for every element but the last', '3'],
    unclear: ['A few, it depends on how the loop is written', 'It depends, maybe half of them'],
    explained: 'It walks in from both ends and swaps each pair until the pointers meet in the middle',
  },
  splitString: {
    right: (key) => [key, `It returns four pieces: empty, a, empty, b`, `[ ${key.replace(/", "/g, '" , "')} ]`],
    wrong: () => ['"a", "b"', 'Just two pieces, "a" and "b", because the empty ones are skipped', '"", "a", "b"'],
    unclear: ['A list with the letters in it, maybe some empty ones', 'It splits it at the commas'],
    explained: 'The function scans the string and cuts it at each delimiter into separate pieces',
  },
  playCraps: {
    right: (key) => [key, `It returns ${key}, the house wins on the 7`, `${key}, i think`],
    wrong: () => ['0', 'The player wins right away so 0', '2'],
    unclear: ['Somebody wins at some point', 'It depends on the point number'],
    explained: 'It keeps rolling the dice until the player wins or loses by the rules',
  },
  mode: {
    right: (key) => [key, `${key}, the tie goes to the smaller number`, `it's ${key}`],
    wrong: () => ['5', 'The mode is 9', '5 and 2'],
    unclear: ['5 or 2, they appear equally often', 'It depends on how the tie is broken'],
    explained: 'It counts how often each number shows up and keeps the most frequent',
  },
};

/**
 * The two paths added for the checker fix of explained answers (D1). Each names its student; the answer is typed as written.
 *   P1  an explained main answer whose LAST list is right (the quoted pieces sit inside a sentence)
 *   P2  an explained main answer whose last list is wrong (an empty piece is missing)
 */
const D1_PATHS = [
  { user: 'fakeuser08', name: 'P1', logicRight: true, goodFollowUps: true, variant: 0, answer: 'the first comma gives an empty piece, then "a", then another empty one between the two commas, then "b". so "", "a", "", "b"', label: 'P1 explained main answer, last list right' },
  { user: 'fakeuser05', name: 'P2', logicRight: false, goodFollowUps: true, variant: 0, answer: 'first an empty one, then "a", then "b". so "", "a", "b"', label: 'P2 explained main answer, last list wrong' },
];

const bigger = (text) => {
  const t = String(text);
  if (t.trim() === '[]') return '["x"]';
  if (/-?\d+/.test(t)) return t.replace(/-?\d+/, (n) => String(Number(n) + 1));
  // a list of quoted pieces: the same list without its last piece (or one piece "x" when there is only one)
  const items = t.match(/"[^"]*"/g);
  if (items) return items.length > 1 ? `[${items.slice(0, -1).join(', ')}]` : '["x"]';
  return `${t}x`;
};

/** A code answer (predict output, a trace stop "name=value, ...", a what-if output) in three formats. */
function codeFormats(answer) {
  const a = String(answer);
  const stop = a.split(/,\s*(?=[^,=]+=)/).map((p) => ({ name: p.slice(0, p.indexOf('=')), value: p.slice(p.indexOf('=') + 1) }));
  if (stop.length && a.includes('=') && !/^[\[{]/.test(a)) {
    // an empty string is typed as "" (an empty answer is not an answer)
    const values = stop.map((s) => s.value.replace(/^"|"$/g, '') || '""');
    return [values.join(' and '), stop.map((s) => `${s.name} is ${s.value.replace(/^"|"$/g, '') || '""'}`).join(', '), a];
  }
  return [a, `It gives ${a}`, a.replace(/[\[\]{}]/g, '').replace(/,\s*/g, ' ')];
}

/** A backup question (a C++ concept question asked in place of a needs-manual follow-up): three ways to type the key, and a wrong answer. */
const BACKUP_ANSWERS = {
  right: (key) => [key, `It is ${key}`, key.replace(/[\[\],]/g, ' ').replace(/\s+/g, ' ').trim() || key],
  wrong: (key) => bigger(key),
};

/** The step question of case 4 (right answers in three formats, a wrong one) per function; `key` is the plan's answer key. */
const STEP = {
  reverseList: { right: (key) => codeFormats(key), wrong: (key) => codeFormats(bigger(key))[0] },
  splitString: {
    right: (key) => [key, `The pieces so far are ${key}`, `[ ${key.replace(/", "/g, '" , "')} ]`],
    wrong: (key, variant) => { const wrong = (key.match(/"([^"]+)"/g) || []).join(', ') || 'nothing'; return variant % 3 === 1 ? `I think it is ${wrong}` : wrong; },
  },
  playCraps: {
    right: (key) => { const [sum, outcome] = key.split(', '); return [key, `The sum is ${sum} and it sets a ${outcome === 'point' ? 'point' : outcome}`, `${sum}, ${outcome === 'point' ? 'the game goes on, it sets a point' : outcome}`]; },
    wrong: (key, variant) => { const [sum] = key.split(', '); return variant % 3 === 1 ? `The sum is ${Number(sum) + 1} and it sets a point` : `${sum}, the player wins`; },
  },
  mode: { right: (key) => [key, `${key} times`, `it's ${key}`], wrong: (key) => String(Number(key) + 1) },
};
const wrongCode = (answer) => codeFormats(bigger(answer))[0];

// ---- the scripted paths ------------------------------------------------------------------------------------------------------------

const caseOf = (q, logicRight) => (q.codeRight === true ? (logicRight ? 1 : 3) : (logicRight ? 2 : 4));

/** What is expected to be asked after the main answer, by case (the text exactly as the student would see it). */
function nextAfterMain(q, c, plan) {
  const co = q.cases[`case${c}`];
  if (!co || !co.available) return { text: null, note: `case ${c} is not prepared for this student` };
  const f = co.followUp1;
  // a follow-up the plan could not prepare (needs manual) is asked as the first backup question of the function
  const backup = f.needsManual ? (BACKUPS[q.function] || [])[0] : null;
  if (backup) return { text: shown(plan, backup.question, backup.key, q.function, 'backup'), note: null, f };
  return { text: f.text ? shown(plan, f.text, f.type === 'stepQuestion' ? f.answerKey : f.answer, q.function, f.type) : null, note: f.unavailable ? `not available: ${f.unavailable}` : null, f };
}

/** The follow-up steps of one case, each with a right (`good`) or wrong answer. */
function followUpSteps(q, c, good, variant, plan) {
  const sh = (f, key) => shown(plan, f.text, key, q.function, f.type);
  const co = q.cases[`case${c}`];
  const steps = [];
  const f1 = co.followUp1;
  const f2 = co.followUp2;
  const pick = (answer) => (String(answer).trim() === '[]' ? '[]' : codeFormats(answer)[variant % 3]);
  const bug = (f) => (f && f.bug) || null;
  // the backup question that takes the place of a needs-manual follow-up: B1 for the first such slot of the function, B2 for the second
  let backupsUsed = 0;
  const pushBackup = (f) => {
    if (!f || !f.needsManual) return;
    const b = (BACKUPS[q.function] || [])[backupsUsed];
    if (!b) return;
    backupsUsed += 1;
    steps.push({ asks: shown(plan, b.question, b.key, q.function, 'backup'), kind: 'backup', answer: good ? BACKUP_ANSWERS.right(b.key)[variant % 3] : BACKUP_ANSWERS.wrong(b.key), expected: good ? 'correct' : 'wrong', answerType: 'concept', key: b.key, note: `backup ${b.id} in place of a needs-manual follow-up` });
  };
  const bugText = (b) => {
    if (!b) return null;
    const dir = fs.readdirSync(path.join(A2, 'variants')).find((d) => d.startsWith(`${b}-`));
    if (!dir) return null;
    const meta = JSON.parse(fs.readFileSync(path.join(A2, 'variants', dir, 'meta.json'), 'utf8'));
    return meta.bugs && meta.bugs[0] ? meta.bugs[0].description : null;
  };

  /** A code follow-up (what-if output, what-if state, predict on buggy code) with a right or a wrong answer. */
  const codeStep = (fu, wrongText) => ({ asks: sh(fu, fu.answer), kind: fu.type, answer: good ? pick(fu.answer) : (wrongText || wrongCode(fu.answer)), expected: good ? 'correct' : 'wrong', answerType: 'code', key: fu.answer });
  if (c === 1 || c === 3) {
    // "it stays the same" is a specific wrong answer to a what-if output question (the output before the change)
    if (f1 && f1.text) steps.push(codeStep(f1, f1.type === 'whatIf' && variant % 2 === 1 && String(f1.answer).trim() !== '[]' ? 'It would stay the same' : null));
    else pushBackup(f1);
    if (f2 && f2.text) steps.push(codeStep(f2, null));
    else pushBackup(f2);
  } else if (c === 2) {
    const why = bugText(bug(f1));
    // the right answers name the real cause and the real line and change of THEIR code (lib/right-answers.js); the wrong ones are plainly wrong
    const mine = caseTwoAnswers({ bug: bug(f1), code: codeOf(plan), fn: q.function, description: why });
    steps.push({ asks: f1.text, kind: 'debug', answer: good ? mine.why : 'I think the compiler or the test is wrong, my code looks fine', expected: good ? 'correct' : 'wrong', answerType: 'code', key: `explains why their code gives ${f1.theirOutput} (the bug${why ? `: ${why}` : ''})` });
    steps.push({ asks: f2.text, kind: 'change', answer: good ? mine.change : mine.wrongChange, expected: good ? 'correct' : 'wrong', answerType: 'code', key: good ? `a change, in words, that fixes the bug${mine.lineNumber === null ? '' : ` (the bug is on line ${mine.lineNumber})`}` : 'a change that does not fix the bug' });
  } else {
    if (f1 && f1.text) steps.push({ asks: sh(f1, f1.answerKey), kind: 'stepQuestion', answer: good ? STEP[q.function].right(f1.answerKey)[variant % 3] : STEP[q.function].wrong(f1.answerKey, variant), expected: good ? 'correct' : 'wrong', answerType: 'logic', key: f1.answerKey });
    else pushBackup(f1);
    if (f2 && f2.text) steps.push(codeStep(f2, null));
    else pushBackup(f2);
  }
  return steps;
}

/** The paths of one student and function: [{ id, label, case, steps: [...] }]. A step is { asks, answer, expected, answerType, key, next }. */
function pathsFor(plan, q, wanted) {
  const out = [];
  const fn = q.function;
  const L = LOGIC[fn];
  wanted.forEach(({ kind, logicRight, variant, goodFollowUps, answer: fixed, label, lastStep }, n) => {
    const id = `${plan.githubUsername}/${fn}/${n + 1}`;
    const steps = [];
    if (kind === 'dontKnow') {
      // "I don't know" on the main question: no clarify, counted as not right (case 3 or 4); the first follow-up is "don't know" too, the rest is answered
      const c = caseOf(q, false);
      steps.push({ asks: shown(plan, q.text, q.answerKey, fn, 'logic'), answer: DONT_KNOW[variant % 2], expected: 'dont_know', answerType: 'logic', key: q.answerKey, case: c, next: nextAfterMain(q, c, plan).text || nextAfterMain(q, c, plan).note, note: 'no clarify question: it counts as not right' });
      const rest = followUpSteps(q, c, goodFollowUps, variant, plan);
      if (rest[0]) Object.assign(rest[0], { answer: DONT_KNOW[2 + (variant % 2)], expected: 'dont_know' });
      rest.forEach((st) => steps.push(st));
      out.push({ id, label: "don't know on the main question, then a don't know follow-up", case: c, unclear: false, extra: 'dontKnow', steps });
      return;
    }
    if (kind === 'explained') {
      // an explanation with no value: the reader finds no final value, the clarify question is asked, the step is labelled "explained, no value"
      steps.push({ asks: shown(plan, q.text, q.answerKey, fn, 'logic'), answer: L.explained, expected: 'unclear', answerType: 'logic', key: q.answerKey, next: shown(plan, q.clarify, q.answerKey, fn, 'logic'), note: 'asked once, not counted as a follow-up', expectLabel: 'explained, no value' });
      const exact = logicRight ? L.right(q.answerKey)[variant % 3] : L.wrong()[variant % 3];
      const c = caseOf(q, logicRight);
      steps.push({ asks: shown(plan, q.clarify, q.answerKey, fn, 'logic'), answer: exact, expected: logicRight ? 'correct' : 'wrong', answerType: 'logic', key: q.answerKey, case: c, next: nextAfterMain(q, c, plan).text || nextAfterMain(q, c, plan).note });
      followUpSteps(q, c, goodFollowUps, variant, plan).forEach((st) => steps.push(st));
      out.push({ id, label: `explained, no value, then ${logicRight ? 'right' : 'wrong'}`, case: c, unclear: false, extra: 'explained', steps });
      return;
    }
    if (kind === 'unclear') {
      const vague = L.unclear[variant % 2];
      steps.push({ asks: shown(plan, q.text, q.answerKey, fn, 'logic'), answer: vague, expected: 'unclear', answerType: 'logic', key: q.answerKey, next: shown(plan, q.clarify, q.answerKey, fn, 'logic'), note: 'asked once, not counted as a follow-up' });
      const exact = logicRight ? L.right(q.answerKey)[variant % 3] : L.wrong()[variant % 3];
      const c = caseOf(q, logicRight);
      steps.push({ asks: shown(plan, q.clarify, q.answerKey, fn, 'logic'), answer: exact, expected: logicRight ? 'correct' : 'wrong', answerType: 'logic', key: q.answerKey, case: c, next: nextAfterMain(q, c, plan).text || nextAfterMain(q, c, plan).note });
      followUpSteps(q, c, goodFollowUps, variant, plan).forEach((s) => steps.push(s));
      out.push({ id, label: `unclear, then ${logicRight ? 'right' : 'wrong'}`, case: c, unclear: true, steps });
      return;
    }
    const c = caseOf(q, logicRight);
    const answer = fixed || (logicRight ? L.right(q.answerKey)[variant % 3] : L.wrong()[variant % 3]);
    steps.push({ asks: shown(plan, q.text, q.answerKey, fn, 'logic'), answer, expected: logicRight ? 'correct' : 'wrong', answerType: 'logic', key: q.answerKey, case: c, next: nextAfterMain(q, c, plan).text || nextAfterMain(q, c, plan).note });
    followUpSteps(q, c, goodFollowUps, variant, plan).forEach((s) => steps.push(s));
    if (lastStep) Object.assign(steps[steps.length - 1], lastStep);
    out.push({ id, label: label || `logic ${logicRight ? 'right' : 'wrong'}, follow-ups ${goodFollowUps ? 'right' : 'wrong'}`, case: c, unclear: false, steps });
  });
  return out;
}

/** The compile-error and the logic-only questions: one scripted path each, right for the first and wrong for the others. */
function simplePath(plan, q, right) {
  const id = `${plan.githubUsername}/${q.function}/compile`;
  if (q.kind === 'logic') {
    const L = LOGIC[q.function];
    return { id, label: 'logic only, no follow-ups (no code to ask about)', case: null, unclear: false, steps: [{ asks: shown(plan, q.text, q.answerKey, q.function, 'logic'), answer: right ? L.right(q.answerKey)[0] : L.wrong()[0], expected: right ? 'correct' : 'wrong', answerType: 'logic', key: q.answerKey, next: 'nothing: the interview moves to the next function' }] };
  }
  return {
    id, label: `compile error, answer ${right ? 'right' : 'wrong'}, no follow-ups`, case: null, unclear: false,
    steps: [{ asks: q.text, answer: right ? compileAnswer({ message: q.answerKey, line: q.line, code: codeOf(plan) }) : 'I think the function name is spelled wrong, I would rename it', expected: right ? 'correct' : 'wrong', answerType: 'compile', key: `${q.answerKey} (a fix on the line before also counts)`, next: 'nothing: the interview moves to the next function' }],
  };
}

/**
 * Choose the paths so that every reachable case and the unclear path appear at least twice per function, spreading them over the students.
 * Returns Map "student|function" -> wanted list.
 */
function assign(plans) {
  const wanted = new Map();
  const load = new Map();
  const add = (plan, q, spec) => { const k = `${plan.githubUsername}|${q.function}|${q.index}`; wanted.set(k, [...(wanted.get(k) || []), spec]); load.set(plan.githubUsername, (load.get(plan.githubUsername) || 0) + 1); };
  const logicQs = plans.flatMap((p) => p.questions.filter((q) => q.kind === 'logic' && q.cases).map((q) => ({ plan: p, q })));
  const functions = [...new Set(logicQs.map(({ q }) => q.function))];
  for (const fn of functions) {
    const list = logicQs.filter(({ q }) => q.function === fn);
    const byLoad = (items) => [...items].sort((a, b) => (load.get(a.plan.githubUsername) || 0) - (load.get(b.plan.githubUsername) || 0));
    for (const c of [1, 2, 3, 4]) {
      const reachable = list.filter(({ q }) => q.cases[`case${c}`].available && caseOf(q, c === 1 || c === 2) === c);
      if (reachable.length === 0) continue;
      const chosen = byLoad(reachable).slice(0, 2);
      // two paths: with one student, the same student twice with different formats and different follow-up answers
      [0, 1].forEach((i) => { const { plan, q } = chosen[i] || chosen[0]; add(plan, q, { kind: 'main', logicRight: c === 1 || c === 2, variant: i, goodFollowUps: i === 0 }); });
    }
    // unclear: one that ends right and one that ends wrong, on the students with the least so far
    const few = byLoad(list);
    [0, 1].forEach((i) => { const { plan, q } = few[i] || few[0]; add(plan, q, { kind: 'unclear', logicRight: i === 0, variant: i, goodFollowUps: i === 1 }); });
    // "I don't know" (two) and an explained answer with no value (two): on the students with the least so far, whatever case their code allows
    const usable = (right) => byLoad(list.filter(({ q }) => q.cases[`case${caseOf(q, right)}`].available));
    [0, 1].forEach((i) => { const first = usable(false)[0]; if (first) add(first.plan, first.q, { kind: 'dontKnow', variant: i, goodFollowUps: i === 0 }); });
    [0, 1].forEach((i) => { const first = usable(i === 0)[0]; if (first) add(first.plan, first.q, { kind: 'explained', logicRight: i === 0, variant: i, goodFollowUps: i === 1 }); });
  }
  // the D1 paths come last, so the earlier paths stay as they were (the load of a student decides who gets them)
  for (const spec of D1_PATHS) {
    const found = logicQs.find(({ plan, q }) => plan.githubUsername === spec.user && q.function === 'splitString');
    if (!found) continue; // the D1 students are the fake students of the pilot; other plan sets (the tests) do not have them
    if (!found.q.cases[`case${caseOf(found.q, spec.logicRight)}`].available) throw new Error(`${spec.name}: case ${caseOf(found.q, spec.logicRight)} is not prepared for ${spec.user}`);
    add(found.plan, found.q, { kind: 'main', ...spec });
  }
  return wanted;
}

function build(plans) {
  const wanted = assign(plans);
  const out = [];
  let simpleRight = true;
  for (const plan of plans) {
    if (plan.noPlan) continue;
    const student = { student: plan.githubUsername, status: plan.status, functions: [] };
    for (const q of plan.questions) {
      if (q.kind === 'unaskable') continue;
      const key = `${plan.githubUsername}|${q.function}|${q.index}`;
      let paths;
      if (q.kind === 'logic' && q.cases) paths = pathsFor(plan, q, wanted.get(key) || []);
      else { paths = [simplePath(plan, q, simpleRight)]; simpleRight = !simpleRight; }
      student.functions.push({ function: q.function, replaces: q.replaces || null, kind: q.kind, codeRight: q.codeRight === undefined ? null : q.codeRight, question: q.text, key: q.answerKey, paths });
    }
    out.push(student);
  }
  return out;
}

function coverage(students) {
  const table = {};
  for (const s of students) for (const f of s.functions) for (const p of f.paths) {
    const row = table[f.function] || (table[f.function] = { 1: 0, 2: 0, 3: 0, 4: 0, unclear: 0, dontKnow: 0, explained: 0, compile: 0, logicOnly: 0 });
    if (p.extra) row[p.extra] += 1;
    else if (p.unclear) row.unclear += 1;
    else if (p.case) row[p.case] += 1;
    else if (f.kind === 'logic') row.logicOnly += 1; else row.compile += 1;
  }
  return table;
}

const cell = (text) => String(text === undefined || text === null ? '' : text).replace(/\|/g, '\\|').replace(/\n/g, ' ');

function render(students) {
  const md = ['# A2 scripted answers (for a person to read; nothing here has been run)', '', 'Each path is one main answer and what follows it. "Expected check" is what the engine should decide about the answer. "Asks next" is the question the student should be given after it. Answers are typed the way a student might: a plain value, a sentence, a bit messy.', ''];
  const cov = coverage(students);
  md.push('## Coverage: scripted paths per case and function', '', '| function | case 1 (logic right, code right) | case 2 (logic right, code wrong) | case 3 (logic wrong, code right) | case 4 (logic wrong, code wrong) | unclear answer | don\'t know | explained, no value | compile-error | logic only |', '|---|---|---|---|---|---|---|---|---|---|---|');
  for (const [fn, r] of Object.entries(cov)) md.push(`| ${fn} | ${r[1]} | ${r[2]} | ${r[3]} | ${r[4]} | ${r.unclear} | ${r.dontKnow} | ${r.explained} | ${r.compile} | ${r.logicOnly} |`);
  md.push('', 'A case that is missing for a function has no fake student whose code allows it (cases 1 and 3 need code that is right for that function; 2 and 4 code that is wrong).', '');
  for (const s of students) {
    md.push(`## ${s.student} (status ${s.status})`, '');
    for (const f of s.functions) {
      md.push(`### ${f.function}${f.replaces ? ` (replaces ${f.replaces})` : ''}: ${f.kind === 'logic' ? `their code is ${f.codeRight === true ? 'right' : f.codeRight === false ? 'wrong' : 'not checked'}` : f.kind}`, '');
      for (const p of f.paths) {
        md.push(`**Path ${p.id}: ${p.label}${p.case ? ` (case ${p.case})` : ''}**`, '', '| # | asked | typed answer | answer type | expected check | expected answer | asks next |', '|---|---|---|---|---|---|---|');
        p.steps.forEach((st, i) => md.push(`| ${i + 1} | ${cell(st.asks)} | ${cell(st.answer)} | ${st.answerType} | ${st.expected === 'dont_know' ? "don't know" : st.expected}${st.expectLabel ? ` (label: ${st.expectLabel})` : ''}${st.case ? ` (then case ${st.case})` : ''} | ${cell(st.key)} | ${cell(st.next || (p.steps[i + 1] ? p.steps[i + 1].asks : 'nothing: the interview moves to the next function'))} |`));
        md.push('');
      }
    }
  }
  return `${md.join('\n')}\n`;
}

function main() {
  const args = { plans: `${BASE}/plans`, out: `${BASE}/scripted` };
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i += 1) { if (argv[i] === '--plans' || argv[i] === '--out') { args[argv[i].slice(2)] = argv[i + 1]; i += 1; } else throw new Error(`unknown argument ${argv[i]}`); }
  if (insideRepo(args.out) || insideRepo(args.plans)) throw new Error('the plans and the scripted answers must be outside the repo folder (the repo is public)');
  const plans = fs.readdirSync(args.plans).filter((f) => f.endsWith('.json') && f !== 'reference.json' && f !== 'overrides.json').map((f) => JSON.parse(fs.readFileSync(path.join(args.plans, f), 'utf8'))).sort((a, b) => (a.githubUsername < b.githubUsername ? -1 : 1));
  const students = build(plans);
  fs.mkdirSync(args.out, { recursive: true });
  fs.writeFileSync(path.join(args.out, 'scripted-answers.md'), render(students));
  fs.writeFileSync(path.join(args.out, 'scripted-answers.json'), `${JSON.stringify({ coverage: coverage(students), students }, null, 2)}\n`);
  console.log(`scripted answers for ${students.length} students in ${args.out}`);
  console.log(JSON.stringify(coverage(students)));
}

module.exports = { build, coverage, render, assign, codeFormats, wrongCode, caseOf };

if (require.main === module) { try { main(); } catch (error) { console.error(error.message); process.exit(1); } }

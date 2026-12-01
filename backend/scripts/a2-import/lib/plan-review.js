// plan-review.md (version 5): every plan in plain, readable form, every question with its expected answer in each case branch. Written under
// D:/a2-pilot-test, never inside the repo.
const q = (text) => '`' + String(text).replace(/`/g, "'") + '`';
const PRIMARY_FUNCTIONS = ['reverseList', 'splitString', 'playCraps', 'mode'];

const CASE_TITLES = {
  case1: 'Case 1: logic answer right, their code right',
  case2: 'Case 2: logic answer right, their code wrong',
  case3: 'Case 3: logic answer wrong, their code right',
  case4: 'Case 4: logic answer wrong, their code wrong',
};

const logicQuestions = (plans) => plans.filter((p) => !p.noPlan).flatMap((p) => p.questions.filter((x) => x.kind === 'logic').map((x) => ({ plan: p, q: x })));
const caseNumber = (name) => Number(name.replace('case', ''));

/** Every follow-up of an available case, as [{ plan, q, caseName, key, f }]. */
function followUpsOf(withCases) {
  const out = [];
  for (const { plan, q: x } of withCases) {
    for (const [name, c] of Object.entries(x.cases)) {
      if (!c.available) continue;
      ['followUp1', 'followUp2'].forEach((key) => { if (c[key]) out.push({ plan, q: x, caseName: name, key, f: c[key] }); });
    }
  }
  return out;
}

function summarize(plans) {
  const withPlan = plans.filter((p) => !p.noPlan);
  const logic = logicQuestions(plans);
  const withCases = logic.filter(({ q: x }) => x.cases);
  const codeRight = {};
  for (const fn of PRIMARY_FUNCTIONS) {
    const list = withCases.filter(({ q: x }) => x.function === fn);
    if (list.length) codeRight[fn] = { right: list.filter(({ q: x }) => x.codeRight === true).length, wrong: list.filter(({ q: x }) => x.codeRight === false).length, unknown: list.filter(({ q: x }) => x.codeRight === null).length };
  }
  const all = followUpsOf(withCases);
  const types = {};
  all.filter(({ f }) => !f.unavailable).forEach(({ f }) => { types[f.type] = (types[f.type] || 0) + 1; });
  const needsManual = all.filter(({ f }) => f.needsManual).map(({ plan, q: x, caseName, key, f }) => `${plan.githubUsername} ${x.function} case ${caseNumber(caseName)} follow-up ${key === 'followUp1' ? 1 : 2} (${f.type}): ${f.unavailable}`);
  const sameChange = all.filter(({ f }) => f.sameChangeAsFollowUp1).map(({ plan, q: x, caseName }) => `${plan.githubUsername} ${x.function} case ${caseNumber(caseName)}`);
  const compile = {
    byStatus: withPlan.reduce((acc, p) => ({ ...acc, [p.status]: (acc[p.status] || 0) + 1 }), {}),
    compileErrorQuestions: withPlan.flatMap((p) => p.questions).filter((x) => x.kind === 'compileError' || x.kind === 'compileErrorOutside').length,
    noFollowUps: logic.filter(({ q: x }) => !x.cases).length,
  };
  const unavailable = all.filter(({ f }) => f.unavailable && !f.needsManual).map(({ plan, q: x, caseName, key, f }) => `${plan.githubUsername} ${x.function} ${caseName} ${key}: ${f.unavailable}`);
  return { students: withPlan.length, withoutPlan: plans.filter((p) => p.noPlan), codeRight, types, needsManual, sameChange, compile, unavailable };
}

/** What their code gives on an input, as the review page shows it. */
const codeGives = (t) => (!t ? null : t.status === 'ok' ? q(t.output) : t.status);

/** One follow-up exactly as the student would see it, with the expected answer and what kind of answer it is. */
function followUpLines(label, f) {
  if (!f) return [`- ${label}: none`];
  if (f.needsManual) return [`- ${label} (${f.type}): **NEEDS MANUAL**: ${f.unavailable}`];
  if (f.unavailable) return [`- ${label} (${f.type}): not available: ${f.unavailable}`];
  const out = [`- ${label} (${f.type}):`, `  > ${f.text}`];
  if (f.type === 'whatIf') out.push(`  - Line ${f.line}: ${q(f.oldLine)} becomes ${q(f.newLine)}; their output before the change: ${q(f.theirOutputBeforeTheChange)}`);
  if (f.type === 'whatIfState') {
    out.push(`  - Line ${f.line}: ${q(f.oldLine)} becomes ${q(f.newLine)}; breakpoint on line ${f.breakpoint}, stop ${f.k} of ${f.totalStops}, expression ${q(f.expression)}${f.sameChangeAsFollowUp1 ? '; the same change as follow-up 1 (no other usable change)' : ''}`);
    out.push(`  - Value before the change at that stop: ${f.valueBeforeTheChange === null || f.valueBeforeTheChange === undefined ? 'not available' : q(f.valueBeforeTheChange)}`);
  }
  if (f.type === 'predictBuggy') out.push(`  - Their output ${q(f.answer)} differs from the spec answer ${q(f.specAnswer)} on this input`);
  if (f.type === 'debug') out.push(`  - Shows their output ${q(f.theirOutput)} and the spec answer ${q(f.specAnswer)}${f.targeted ? ` (targeted input, ${f.bug || 'bug'})` : ''}`);
  if (f.type === 'change') out.push('  - Expected: a change to their code, explained in words, that fixes the bug the debug question found (judged by the checker model; the instructor override decides later).');
  if (f.type === 'stepQuestion') out.push(`  - Input: ${q(f.input.display)} (the main input). Expected answer (logic answer, worked out from the spec: ${f.compare === 'craps' ? 'sum and win/lose/point' : 'a value'}): ${q(f.answerKey)}`);
  if (f.theirCode && f.type !== 'stepQuestion') out.push(`  - Their code gives ${codeGives(f.theirCode)} on ${q(f.theirCode.input)}${f.specAnswer !== undefined && f.specAnswer !== null ? `; the spec gives ${q(f.specAnswer)}` : ''}`);
  if (f.answer !== undefined && f.answer !== null) out.push(`  - Expected answer (${f.answerType} answer, from their code): ${q(f.answer)}`);
  return out;
}

function questionBlock(x) {
  const lines = [];
  const title = `${x.replaces ? `${x.function} replaces ${x.replaces}` : x.function}${x.replacedFunction ? ` (replaces the ${x.replacedFunction} question)` : ''}`;
  if (x.kind === 'unaskable') { lines.push(`#### Question ${x.index}: ${title}, no question`, '', `No question: ${x.reason}`, ''); return lines; }
  if (x.kind === 'compileError' || x.kind === 'compileErrorOutside') {
    lines.push(`#### Question ${x.index}: ${title}, compile error`, '', `> ${x.text}`, '', `- Line of their code: ${x.line}: ${q(x.lineText)}`, `- Answer key (the compiler message; a fix on the line just before also counts): ${q(x.answerKey)}`, '- No follow-ups for a compile-error question.', '');
    return lines;
  }
  lines.push(`#### Question ${x.index}: ${title}, logic (the main question)`, '', `> ${x.text}`, '');
  lines.push(`- Expected answer (logic answer, the spec): ${q(x.answerKey)}`);
  if (x.theirCode) lines.push(`- Their code gives ${codeGives(x.theirCode)} on ${q(x.theirCode.input)}${x.codeComparable === false ? ' (the answer is a count, so it is not compared with this value)' : ''}; the spec gives ${q(x.theirCode.spec)}`);
  lines.push(`- If the answer is unclear, once and not counted as a follow-up: > ${x.clarify}`);
  if (!x.cases) { lines.push(`- No follow-ups: ${x.note}`, ''); return lines; }
  const right = x.codeRight === true ? `yes (the spec answer on all ${x.codeRightChecked} safe inputs)` : x.codeRight === false ? `no (differs on ${x.codeRightFailing.length} of ${x.codeRightChecked} safe inputs: ${x.codeRightFailing.map(q).join(', ')})` : 'unknown (no input ran cleanly)';
  lines.push(`- Their code is right for ${x.function}: ${right}`, '');
  for (const key of ['case1', 'case2', 'case3', 'case4']) {
    const c = x.cases[key];
    lines.push(`**${CASE_TITLES[key]}**`, '');
    if (!c.available) { lines.push(`Not possible for this student: ${c.reason}`, ''); continue; }
    lines.push(...followUpLines('Follow-up 1', c.followUp1), ...followUpLines('Follow-up 2', c.followUp2), '');
  }
  return lines;
}

function renderReview(plans, { records = {} } = {}) {
  const s = summarize(plans);
  const md = ['# A2 plan review (version 5, every follow-up needs their own code)', '', '## Summary', ''];
  md.push(`- Students with a plan: ${s.students}. Without a plan: ${s.withoutPlan.length}${s.withoutPlan.length ? ` (${s.withoutPlan.map((p) => `${p.githubUsername}: ${p.noPlan}`).join('; ')})` : ''}.`);
  md.push(`- "Their code is right" per function (logic questions that have follow-ups): ${Object.entries(s.codeRight).map(([fn, c]) => `${fn} right ${c.right}, wrong ${c.wrong}${c.unknown ? `, unknown ${c.unknown}` : ''}`).join('; ') || 'none'}.`);
  md.push(`- Follow-ups prepared by type: ${Object.entries(s.types).map(([t, n]) => `${t} ${n}`).join(', ') || 'none'}.`);
  md.push(`- Follow-ups that need manual: ${s.needsManual.length}${s.needsManual.length ? `: ${s.needsManual.join('; ')}` : ''}.`);
  md.push(`- What-if state on the same change as follow-up 1 (only one usable change): ${s.sameChange.length}${s.sameChange.length ? `: ${s.sameChange.join('; ')}` : ''}.`);
  md.push(`- Compile groups: ${Object.entries(s.compile.byStatus).map(([k, n]) => `${k} ${n}`).join(', ') || 'none'}. Compile-error questions: ${s.compile.compileErrorQuestions}. Logic questions with no follow-ups (no code to ask about): ${s.compile.noFollowUps}.`);
  md.push(`- Other follow-ups that could not be prepared: ${s.unavailable.length}${s.unavailable.length ? `: ${s.unavailable.join('; ')}` : ''}.`, '');
  for (const p of plans) {
    md.push(`## ${p.githubUsername}: status ${p.status}`, '');
    if (p.noPlan) { md.push(`No plan: ${p.noPlan}`, ''); continue; }
    const rec = records[p.importId];
    if (rec) md.push(`Commit ${String(rec.commitHash).slice(0, 7)}; header used: ${rec.headerUsed || '-'}.`, '');
    if (p.notes.length) md.push(...p.notes.map((n) => `- Note: ${n}`), '');
    for (const x of p.questions) md.push(...questionBlock(x));
  }
  return `${md.join('\n')}\n`;
}

module.exports = { renderReview, summarize };

// Finding the what-if changes of one student's function: a small edit to one line of THEIR code that changes what the function does, so
// the student can be asked "with this change, what would it return for X?" (what-if output) or "... what is <variable> at the Kth stop?"
// (what-if state). The question shows the whole old and new line.
//
// An edit is accepted only when (all run in Docker, gcc:13, no network):
//   - the changed copy compiles and, on the input, runs without any sanitizer report (-fsanitize=address,undefined), crash or time limit
//   - its output differs from the student's own output on that input
//   - it is never the fix: when the student's output is not the spec answer, the edit must not make it the spec answer
// Lines of the loop header (for / while) are tried last. The edits are simple, one change on one line: a comparison made stricter or looser
// (< <=, > >=, == !=), a number one bigger (+ 1 -> + 2, - 1 -> - 2) and a step of one made a step of two (i++ -> i += 2).
const harness = require('../../../shared/nodejs/services/harness-builder');
const { contextOf } = require('./lines');
const { classifySanitizerRun, classifyPlainRun } = require('./analyze');
const { checkWhatIf } = require('../../eval/a2/selection');

const MAX_EDITS = 24;
// An answer the student has to work out by hand: a long list is not asked.
const MAX_ANSWER_CHARS = 60;
const LOOP_HEADER = /^\s*(for|while)\b/;

/** [regex on the masked line, how to turn the matched text into the replacement] */
const OPERATORS = [
  [/ <= /g, () => ' < '],
  [/ < /g, () => ' <= '],
  [/ >= /g, () => ' > '],
  [/ > /g, () => ' >= '],
  [/ == /g, () => ' != '],
  [/ != /g, () => ' == '],
  [/\+ 1(?![\d.])/g, () => '+ 2'],
  [/- 1(?![\d.])/g, () => '- 2'],
  [/\b\w+\+\+/g, (m) => `${m.slice(0, -2)} += 2`],
];

const countOf = (text, find) => { let n = 0; for (let at = text.indexOf(find); at >= 0; at = text.indexOf(find, at + 1)) n += 1; return n; };

/**
 * The edits to try for one function, in the order they are tried: lines of the body first (in file order), loop header lines last.
 * @returns {Array<{ line: number, find: string, replace: string, oldLine: string, newLine: string, loopHeader: boolean }>}
 */
function candidateEdits(code, fnName) {
  const ctx = contextOf(code, fnName);
  if (ctx.error) return [];
  const edits = [];
  for (const n of ctx.body) {
    const masked = ctx.masked[n - 1];
    const original = ctx.lines[n - 1];
    if (masked.trim() === '') continue;
    const loopHeader = LOOP_HEADER.test(masked);
    for (const [re, make] of OPERATORS) {
      re.lastIndex = 0;
      for (const m of masked.matchAll(re)) {
        const find = original.slice(m.index, m.index + m[0].length);
        const replace = make(find);
        // the text must be on the line exactly once (buildWhatIfProgram's rule), and the edit must change something
        if (find === replace || countOf(original, find) !== 1) continue;
        edits.push({ line: n, find, replace, oldLine: original.trim(), newLine: original.replace(find, () => replace).trim(), loopHeader });
      }
    }
  }
  return [...edits.filter((e) => !e.loopHeader), ...edits.filter((e) => e.loopHeader)];
}

/**
 * Find the usable changes of one function: edits, each on a line of its own, that pass every rule on at least one input. At most `limit`
 * changes are returned, in the order the edits are tried. For every change the outcome on EVERY input is kept, because the two what-if
 * questions use them differently: the what-if OUTPUT question needs an input where the output differs (`differs`), the what-if STATE question
 * only needs a run without a sanitizer report (`clean`), since it asks about a variable, not about the output.
 * @param {{ docker: object, parts: {header:string, studentSource:string}, driver: string, code: string, fn: string,
 *           inputs: Array<{cmd:string, display:string, spec:string, output:string}>, maxEdits?: number, limit?: number, must?: string[] }} args
 *   inputs: the inputs the questions may use, each with the student's own output (output) and the spec answer.
 *   must: commands that need at least one change that alters their output (the main input of case 3); edits are tried past `limit` until each has one.
 * @returns {Promise<{ changes: Array<{ edit: object, outcomes: Array<{ input: object, clean: boolean, differs: boolean, output: string|null }> }>, tried: number, reason: string|null }>}
 */
async function findChanges({ docker, parts, driver, code, fn, inputs, maxEdits = MAX_EDITS, limit = 3, must = [], window = 1 }) {
  if (inputs.length === 0) return { changes: [], tried: 0, reason: 'no safe input to ask it on' };
  const edits = candidateEdits(code, fn).slice(0, maxEdits);
  if (edits.length === 0) return { changes: [], tried: 0, reason: 'no line of the function has a simple change to try' };
  let tried = 0;
  const why = [];
  const changes = [];
  const covered = (cmd) => changes.some((c) => c.outcomes.some((o) => o.differs && o.input.cmd === cmd));

  /** Build and run one edit on every input. Pure with respect to the decision: it only reports what happened. */
  async function evaluate(edit) {
    const found = { edit, why: [], built: false, outcomes: null };
    const built = harness.buildWhatIfProgram({ header: parts.header, studentSource: parts.studentSource, driver, line: edit.line, find: edit.find, replace: edit.replace });
    if (!built.ok) { found.why.push(`line ${edit.line}: ${built.reason}`); return found; }
    found.built = true;
    const ran = await docker.runInputs({ source: built.source, cmds: inputs.map((i) => i.cmd) });
    if (!ran.sanCompile.ok || !ran.plainCompile.ok) { found.why.push(`line ${edit.line} \`${edit.find}\` -> \`${edit.replace}\`: the changed copy does not compile`); return found; }
    found.outcomes = inputs.map((input, i) => {
      const san = classifySanitizerRun(ran.runs[i].san);
      const plain = classifyPlainRun(ran.runs[i].plain);
      if (san.status !== 'ok' || plain.status !== 'ok') { found.why.push(`line ${edit.line} \`${edit.find}\` -> \`${edit.replace}\` on ${input.cmd}: ${san.status !== 'ok' ? `sanitizer ${san.status}` : `plain run ${plain.status}`}`); return { input, clean: false, differs: false, output: null }; }
      const verdict = checkWhatIf({ plain: { stdout: input.output }, whatIf: { status: 'accepted', stdout: plain.output }, spec: input.spec });
      if (verdict.ok && String(plain.output).trim().length > MAX_ANSWER_CHARS) { verdict.ok = false; verdict.reason = 'the answer would be too long to work out by hand'; }
      if (!verdict.ok) found.why.push(`line ${edit.line} \`${edit.find}\` -> \`${edit.replace}\` on ${input.cmd}: ${verdict.reason}`);
      return { input, clean: true, differs: verdict.ok, output: plain.output };
    });
    return found;
  }

  // The edits are tried in order. With a window of W, the next W edits run side by side and their results are then taken in the same order, with
  // the same rules, so the changes found are exactly the ones a window of 1 finds: only the time is shorter.
  let at = 0;
  let done = false;
  while (at < edits.length && !done) {
    const batch = edits.slice(at, at + Math.max(1, window)).filter((e) => !changes.some((c) => c.edit.line === e.line));
    at += Math.max(1, window);
    const results = await Promise.all(batch.map(evaluate));
    for (const r of results) {
      if (changes.length >= limit && must.every(covered)) { done = true; break; }
      if (changes.some((c) => c.edit.line === r.edit.line)) continue; // every change is on a line of its own
      if (r.built) tried += 1;
      why.push(...r.why);
      if (r.outcomes && r.outcomes.some((o) => o.differs)) changes.push({ edit: r.edit, outcomes: r.outcomes });
    }
  }
  return { changes, tried, reason: changes.length ? null : `no edit passed (${why.slice(0, 4).join('; ') || 'none could be built'}${why.length > 4 ? '; ...' : ''})` };
}

module.exports = { candidateEdits, findChanges };

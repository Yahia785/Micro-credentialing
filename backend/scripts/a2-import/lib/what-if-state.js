// The what-if STATE question: "Suppose line N of your f were changed from A to B. You put a breakpoint on line M and run the changed f on X.
// When it stops for the Kth time, what is <expression>?" The expression carries state across the iterations of a loop of THEIR code (see
// state-vars.js), K is at least 2, and the value is the one BEFORE line M runs, read from a real run of the changed copy in Docker. A pair
// is better when the value at the Kth stop differs from the value in the unchanged code (the change shows in the answer) and always needs a
// value that is not the one of the first stop (the state really moves).
const harness = require('../../../shared/nodejs/services/harness-builder');
const { stateCandidates } = require('./state-vars');

// The Kth stop is asked about by hand: K is 2 to MAX_K.
const MAX_K = 4;

/** The value of one variable in a stop text "name=value, name=value" (names may contain spaces); null when it is not there. */
function valueOf(stopText, name) {
  for (const part of String(stopText).split(/,\s*(?=[^,=]+=)/)) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at) === name) return part.slice(at + 1);
  }
  return null;
}

/**
 * Run a trace program on several inputs. Returns Map cmd -> { stops: [text], stdout } or { error }.
 * `build` returns the harness-builder result for the given variables.
 */
async function traceRuns(docker, build, variables, cmds) {
  const built = build(variables.map((v) => ({ name: v.label, expr: v.expr })));
  const out = new Map();
  if (!built.ok) { cmds.forEach((c) => out.set(c, { error: built.reason })); return out; }
  const res = await docker.runPlain({ source: built.source, cmds });
  if (!res.compile.ok) { cmds.forEach((c) => out.set(c, { error: 'the trace copy did not compile' })); return out; }
  cmds.forEach((cmd, i) => {
    const run = res.runs[i] || {};
    out.set(cmd, run.code === 0 ? { stops: harness.parseAllStops(run.stderr, built.marker).map((s) => s.text), stdout: String(run.stdout).trim() } : { error: `the trace copy did not run to the end on ${cmd}` });
  });
  return out;
}

/**
 * @param {{ docker: object, parts: {header:string, studentSource:string}, driver: string, code: string, fn: string,
 *           edit: { line:number, find:string, replace:string }, inputs: Array<{cmd:string, display:string, output:string, theirOutput:string}> }} args
 *   inputs: in preference order, each one already run clean on the changed copy; `output` is what the changed copy prints, `theirOutput` the unchanged code.
 * @returns {Promise<{ ok: true, line, expression, label, k, input, answer, valueBeforeTheChange, totalStops } | { ok: false, reason: string }>}
 */
async function findState({ docker, parts, driver, code, fn, edit, inputs, candidates = null, cache = new Map() }) {
  const lines = candidates || stateCandidates(code, fn);
  if (lines.length === 0) return { ok: false, reason: 'no loop line of the function holds a variable that carries state from one iteration to the next' };
  if (inputs.length === 0) return { ok: false, reason: 'no input that runs cleanly with the change' };
  const cmds = inputs.map((i) => i.cmd);

  /** The runs of one breakpoint line: the changed copy and the code as it is, for all the variables at once, or one at a time when that does not build. */
  async function runLine(cand) {
    const changedBuild = (variables) => harness.buildWhatIfTraceProgram({ header: parts.header, studentSource: parts.studentSource, driver, line: edit.line, find: edit.find, replace: edit.replace, pauseLine: cand.line, variables });
    const plainBuild = (variables) => harness.buildTraceProgram({ header: parts.header, studentSource: parts.studentSource, driver, pauseLine: cand.line, variables });
    // the code as it is does not depend on the change: its runs are kept for the next change of the same function
    const unchangedRuns = (group) => {
      const key = JSON.stringify([cand.line, group.map((v) => v.label), cmds]);
      if (!cache.has(key)) cache.set(key, traceRuns(docker, plainBuild, group, cmds));
      return cache.get(key);
    };
    const groups = [cand.variables, ...(cand.variables.length > 1 ? cand.variables.map((v) => [v]) : [])];
    const results = new Map();
    const why = [];
    for (const group of groups) {
      const [changed, before] = await Promise.all([traceRuns(docker, changedBuild, group, cmds), unchangedRuns(group)]);
      if ([...changed.values()].every((r) => r.error) && group.length > 1) { why.push(`line ${cand.line}: the variables together did not build`); continue; }
      group.forEach((v) => results.set(v.label, { variable: v, changed, before }));
      if (group.length === cand.variables.length) break;
    }
    return { cand, results, why };
  }

  // The lines run side by side; their results are then taken in order, with the same rules as one after the other.
  const ran = await Promise.all(lines.map(runLine));
  const why = [];
  let best = null;
  for (const { cand, results, why: lineWhy } of ran) {
    why.push(...lineWhy);
    for (const { variable, changed, before } of results.values()) {
      for (const input of inputs) {
        const c = changed.get(input.cmd);
        if (!c || c.error) { why.push(`line ${cand.line} ${variable.expr} on ${input.cmd}: ${(c && c.error) || 'not run'}`); continue; }
        if (c.stdout !== String(input.output).trim()) { why.push(`line ${cand.line} ${variable.expr} on ${input.cmd}: instrumentation changed behavior`); continue; }
        const values = c.stops.map((t) => valueOf(t, variable.label));
        if (values.length < 2 || values.some((v) => v === null)) { why.push(`line ${cand.line} ${variable.expr} on ${input.cmd}: stops ${values.length} time(s), K must be at least 2`); continue; }
        const b = before.get(input.cmd);
        const unchanged = b && !b.error && b.stdout === String(input.theirOutput).trim() ? b.stops.map((t) => valueOf(t, variable.label)) : null;
        for (let k = 2; k <= Math.min(values.length, MAX_K); k += 1) {
          if (values[k - 1] === values[0]) continue;
          const score = unchanged && unchanged[k - 1] !== values[k - 1] ? 2 : 1;
          if (!best || score > best.score) {
            best = { score, ok: true, line: cand.line, expression: variable.expr, label: variable.label, k, input, answer: values[k - 1], valueBeforeTheChange: unchanged && unchanged[k - 1] !== undefined ? unchanged[k - 1] : null, totalStops: values.length };
          }
          if (score === 2) break;
        }
        if (best && best.score === 2) { const { score: _s, ...found } = best; return found; }
      }
    }
  }
  if (best) { const { score: _s, ...found } = best; return found; }
  return { ok: false, reason: `no breakpoint line and variable gave a value that moves (${why.slice(0, 3).join('; ') || 'nothing could be built'}${why.length > 3 ? '; ...' : ''})` };
}

module.exports = { findState, valueOf };

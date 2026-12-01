// A fake Docker for the plan tests (no student data, nothing is run). `base` is the student's code as it is; `reference.inputs[cmd].spec` the output
// of a plain run on that input.

/** The 1-based line of the student's code that a program changes against `base` (the trace statement and the header include do not count), or null. */
function changedLine(source, base) {
  const student = source.split('#line 1 "functions.cpp"\n')[1].split('#line 1 "driver.cpp"')[0].replace(/\r/g, '').split('\n');
  const original = base.replace(/\r/g, '').split('\n');
  const clean = (line) => line.replace(/\{ harness_trace::emit\([^;]*\); (.*) \}/, '$1').replace(/harness_trace::emit\([^;]*\); /, '');
  const at = student.findIndex((line, i) => original[i] !== undefined && !/^#include "functions\.h"/.test(original[i]) && clean(line) !== original[i]);
  return at < 0 ? null : at + 1;
}

/**
 * A changed copy (what-if) prints `changed <cmd>` unless `whatIf(cmd, line)` says otherwise. A trace program prints three stops (1, 2, 3 for the code
 * as it is, 10, 20, 30 for a changed copy) for every variable it names, and the same output as a plain run of it.
 */
function makeFakeDocker({ base, reference }) {
  return function fakeDocker({ compileFails = () => false, whatIf = (cmd) => ({ code: 0, stdout: `changed ${cmd}\n`, san: { code: 0, stderr: '' } }) } = {}) {
    return {
      runPlain: jest.fn(async ({ source, cmds }) => {
        if (compileFails(source)) return { compile: { ok: false, errors: 'error' }, runs: [] };
        const marker = (/@@TRACE-[0-9a-f]+@@/.exec(source) || [])[0];
        if (!marker) throw new Error('a plan must not run a plain copy');
        const changed = changedLine(source, base) !== null;
        const labels = [...(/harness_trace::emit\(([^;]*)\);/.exec(source) || [, ''])[1].matchAll(/"([^"]+)", \(/g)].map((m) => m[1]);
        const stops = [1, 2, 3].map((n) => `${marker}\t${n}\t${labels.map((l) => `${l}=${changed ? n * 10 : n}`).join('\t')}`).join('\n');
        return { compile: { ok: true }, runs: cmds.map((cmd) => ({ code: 0, stdout: changed ? `changed ${cmd}\n` : `${reference.inputs[cmd].spec}\n`, stderr: `${stops}\n` })) };
      }),
      runInputs: jest.fn(async ({ source, cmds }) => ({
        sanCompile: { ok: true }, plainCompile: { ok: true },
        runs: cmds.map((cmd) => { const r = whatIf(cmd, changedLine(source, base)); return { san: r.san, plain: { code: r.code, stdout: r.stdout } }; }),
      })),
      cleanup: jest.fn(),
    };
  };
}

module.exports = { makeFakeDocker, changedLine };

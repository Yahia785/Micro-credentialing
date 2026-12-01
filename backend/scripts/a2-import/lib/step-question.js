// The step question of case 4, follow-up 1: a short, mechanical piece of the main question's own input, graded against the spec. The expected
// answer is worked out here from the input and the rules of the assignment (never from the student's code), once, when the plan is built.
//   reverseList  the list after the first two swaps (only the swaps that exist)
//   splitString  the pieces found when the Kth delimiter is reached (K so that an empty piece is among them when the input has one)
//   playCraps    the sum of the first roll's two dice and what it does: win, lose or set a point (compare: 'craps'); only when every value of the
//                main input is 1 to 6, otherwise the spec answer is -1 and there is no step question (the plan marks it needs manual)
//   mode         how many times the most frequent value appears
const { fill } = require('./plan-rules');

const NTH = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth'];
const numbersOf = (cmd) => String(cmd).trim().split(/\s+/).slice(1).map(Number);

/** playCraps: 7 or 11 on the first roll wins, 2, 3 or 12 loses, anything else sets a point. */
const crapsOutcome = (sum) => (sum === 7 || sum === 11 ? 'win' : [2, 3, 12].includes(sum) ? 'lose' : 'point');

function reverseSteps(cmd) {
  const list = numbersOf(cmd);
  const swaps = Math.min(2, Math.floor(list.length / 2));
  if (swaps === 0) return { error: 'the list is too short for a swap' };
  const done = list.slice();
  for (let i = 0; i < swaps; i += 1) [done[i], done[done.length - 1 - i]] = [done[done.length - 1 - i], done[i]];
  return {
    values: { swaps: swaps === 1 ? 'Swap the first and last values.' : 'Swap the first and last values, then swap the second and second-to-last values.' },
    answerKey: `[${done.join(', ')}]`,
  };
}

function splitSteps(cmd) {
  const rest = String(cmd).slice('splitString '.length);
  const delim = rest[0];
  const text = rest.length > 2 ? rest.slice(2) : '';
  const pieces = text.split(delim);
  const complete = pieces.slice(0, -1); // a piece is found when its closing delimiter is reached
  if (complete.length === 0) return { error: 'the string has no delimiter' };
  const wanted = Math.min(2, complete.length);
  let k = wanted;
  const emptyAt = complete.findIndex((piece) => piece === '');
  if (emptyAt >= 0) k = Math.min(complete.length, Math.max(wanted, emptyAt + 1));
  return { values: { nth: NTH[k - 1] }, answerKey: complete.slice(0, k).map((piece) => `"${piece}"`).join(', ') };
}

function crapsSteps(cmd) {
  const dice = numbersOf(cmd);
  if (dice.length < 2) return { error: 'there is no complete first roll' };
  // a die outside 1 to 6 anywhere in the input makes the spec answer -1 (invalid), so there is no first roll to ask about
  if (dice.some((die) => !Number.isInteger(die) || die < 1 || die > 6)) return { error: 'a value of the main input is not a die (1 to 6): the spec answer is -1' };
  const sum = dice[0] + dice[1];
  const outcome = crapsOutcome(sum);
  return { values: {}, answerKey: `${sum}, ${outcome}`, compare: 'craps', answerParts: { sum, outcome } };
}

function modeSteps(cmd) {
  const counts = new Map();
  numbersOf(cmd).forEach((n) => counts.set(n, (counts.get(n) || 0) + 1));
  if (counts.size === 0) return { error: 'there are no values' };
  return { values: {}, answerKey: String(Math.max(...counts.values())) };
}

const BUILDERS = { reverseList: reverseSteps, splitString: splitSteps, playCraps: crapsSteps, mode: modeSteps };

/**
 * The step question of one function on its main input.
 * @returns {{ ok: true, input: {cmd, display}, text: string, answerKey: string, compare: 'value'|'craps', answerParts?: object } | { ok: false, reason: string }}
 */
function stepQuestion(questions, fn) {
  const f = questions.functions[fn];
  if (!f || !f.step || !f.main) return { ok: false, reason: `there is no step question for ${fn}` };
  const build = BUILDERS[fn];
  if (!build) return { ok: false, reason: `there is no step question for ${fn}` };
  const made = build(f.main.input.cmd);
  if (made.error) return { ok: false, reason: made.error };
  return {
    ok: true,
    input: { cmd: f.main.input.cmd, display: f.main.input.display },
    text: fill(f.step.question, { input: f.main.input.display, ...made.values }),
    answerKey: made.answerKey,
    compare: made.compare || 'value',
    ...(made.answerParts ? { answerParts: made.answerParts } : {}),
  };
}

module.exports = { stepQuestion, crapsOutcome };

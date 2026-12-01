// The what-if STATE question ("with that change, when it stops for the Kth time, what is <expression>?") needs a breakpoint line inside a loop of
// the student's function and an expression that carries state from one iteration to the next in THEIR code: an index, an accumulator or a
// partial result (a variable declared before the loop and changed in it, a for loop's own counter, or the size of a vector that grows).
// This file finds those pairs by pattern (nothing is compiled or run here); what-if-state.js then runs them.
const harness = require('../../../shared/nodejs/services/harness-builder');
const { contextOf } = require('./lines');

const SCALAR = /^(?:int|long|long long|short|size_t|unsigned|unsigned int|unsigned long|double|float|bool|char|auto|string|std::string)$/;
const CONTAINER = /^(?:std::)?vector\s*<.*>$/;
const DECLARATION = /^\s*(?:for\s*\(\s*)?(?:const\s+)?((?:unsigned\s+)?(?:long\s+long|long|int|short|size_t|double|float|bool|char|auto|(?:std::)?string|(?:std::)?vector\s*<[^;=(){}]*>))\s*&?\s*([A-Za-z_]\w*)\s*(?:=|;|\{|\(|\[|,)/;
const MAX_VARIABLES_PER_LINE = 3;
const MAX_LINES = 4;

const change = (name) => [
  new RegExp(`(?<![\\w.])${name}\\s*(?:\\+\\+|--)`),
  new RegExp(`(?:\\+\\+|--)\\s*${name}\\b`),
  new RegExp(`(?<![\\w.])${name}\\s*(?:[-+*/%&|^]|<<|>>)?=(?!=)`),
  new RegExp(`(?<![\\w.])${name}\\s*\\.\\s*(?:push_back|emplace_back|append|insert|erase|pop_back|resize)\\s*\\(`),
];
const changedIn = (text, name) => change(name).some((re) => re.test(text));

/** For every line n of the function: the line that opens the innermost block it is in, and for every block start the line that closes it. */
function blocks(ctx) {
  const closeOf = new Map();
  const enclosing = new Map();
  const stack = [];
  for (let n = ctx.def.startLine; n <= ctx.def.endLine; n += 1) {
    const m = ctx.masked[n - 1];
    const leading = /^\s*}/.test(m);
    if (leading) { const open = stack.pop(); if (open !== undefined) closeOf.set(open, n); }
    enclosing.set(n, stack.length ? stack[stack.length - 1] : null);
    let skipFirstClose = leading;
    for (const c of m) {
      if (c === '{') stack.push(n);
      else if (c === '}') {
        if (skipFirstClose) { skipFirstClose = false; continue; }
        const open = stack.pop();
        if (open !== undefined) closeOf.set(open, n);
      }
    }
  }
  return { closeOf, enclosing };
}

/** The variables declared in the function body: { name, type, line, scopeEnd, forHeader }. */
function declarations(ctx, { closeOf, enclosing }) {
  const found = [];
  for (const n of ctx.body.concat([ctx.def.startLine])) {
    const m = ctx.masked[n - 1];
    const hit = DECLARATION.exec(m);
    if (!hit) continue;
    const type = hit[1].replace(/\s+/g, ' ').trim();
    if (!SCALAR.test(type) && !CONTAINER.test(type)) continue;
    const forHeader = /^\s*for\s*\(/.test(m);
    let scopeEnd;
    if (forHeader) scopeEnd = m.includes('{') ? (closeOf.get(n) || n) : n + 1;
    else scopeEnd = enclosing.get(n) ? (closeOf.get(enclosing.get(n)) || ctx.def.endLine) : ctx.def.endLine;
    found.push({ name: hit[2], type, line: n, scopeEnd, forHeader });
  }
  return found;
}

/** The lines of the loop that holds line n: the contiguous run of loop lines around it. */
function loopRun(ctx, n) {
  if (!ctx.inLoop.has(n)) return null;
  let from = n;
  let to = n;
  while (ctx.inLoop.has(from - 1)) from -= 1;
  while (ctx.inLoop.has(to + 1)) to += 1;
  return { from, to };
}

/**
 * The state expressions at line n: variables of the student's function that are in scope before line n runs and carry a value from one
 * iteration of the loop around n to the next. [{ expr, label, name, type }]
 */
function stateAt(ctx, decls, n) {
  const run = loopRun(ctx, n);
  if (!run) return [];
  const out = [];
  for (const d of decls) {
    if (d.line >= n || d.scopeEnd < n) continue;
    const container = CONTAINER.test(d.type);
    let carried = false;
    if (d.forHeader) {
      // the counter of a for loop: changed in its own header (the part after the declaration)
      const header = ctx.masked[d.line - 1];
      const after = header.slice(header.indexOf(';') + 1);
      carried = d.line >= run.from && changedIn(after, d.name);
    } else if (d.line < run.from) {
      for (let k = run.from; k <= run.to && !carried; k += 1) carried = changedIn(ctx.masked[k - 1], d.name);
    }
    if (!carried) continue;
    const expr = container ? `${d.name}.size()` : d.name;
    out.push({ expr, label: container ? `${d.name}.size` : d.name, name: d.name, type: d.type });
  }
  return out;
}

/**
 * The breakpoint lines of the function that can carry a state question: a line of a loop body (not its header) that the trace builder
 * accepts, with the state expressions in scope at it. At most MAX_LINES lines, each with at most MAX_VARIABLES_PER_LINE expressions.
 * @returns {Array<{ line: number, variables: Array<{ expr, label, name, type }> }>}
 */
function stateCandidates(code, fn) {
  const ctx = contextOf(code, fn);
  if (ctx.error) return [];
  const b = blocks(ctx);
  const decls = declarations(ctx, b);
  const out = [];
  for (const n of ctx.body) {
    if (out.length >= MAX_LINES) break;
    const m = ctx.masked[n - 1];
    if (m.trim() === '' || /^\s*(for|while)\b/.test(m) || /^\s*}/.test(m) && m.trim() === '}') continue;
    const run = loopRun(ctx, n);
    if (!run || n === run.from) continue;
    const variables = stateAt(ctx, decls, n).slice(0, MAX_VARIABLES_PER_LINE);
    if (variables.length === 0) continue;
    if (!harness.checkPauseLine(code, n).ok) continue;
    out.push({ line: n, variables });
  }
  return out;
}

module.exports = { stateCandidates, stateAt, blocks, declarations, loopRun };

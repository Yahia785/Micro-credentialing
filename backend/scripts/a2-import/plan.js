#!/usr/bin/env node
// Builds every student's interview plan (version 5) and a review file to read.
//
//   node scripts/a2-import/plan.js                                  records from the dry-run folder, code from the local repos, plans local only
//   node scripts/a2-import/plan.js --env dev                        records from the ImportedSubmissions-dev table, code from S3; also writes
//                                                                   the plan to each record as a new field "plan" (nothing else is changed)
//
// --records     folder of dry-run record JSON files (default D:/a2-pilot-test/out)
// --repos       folder of the fake/real repositories the records came from (local mode; default D:/a2-pilot-test/repos)
// --out         where plans and plan-review.md go (default D:/a2-pilot-test/plans). Never inside the repo.
// --only        build the plan of one GitHub username only
// --workers    containers that build and run candidates side by side (default 6; 1 is the slow way, the plans are the same)
// --timing     print where the time went for each student (docker calls and their time)
// --refresh-reference   compute the reference answers again (they are saved in <out>/reference.json)
//
// Needs Docker (gcc:13, --network none): the student's code runs only there.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { dockerAvailable, makeDocker, makeDockerPool } = require('./lib/docker');
const git = require('./lib/git');
const { makeStore } = require('./lib/store');
const { tableFor, DEFAULT_BUCKET, DEFAULT_REGION, normalizeUsername } = require('./lib/common');
const { PLANNABLE } = require('./lib/plan-rules');
const { buildPlan } = require('./lib/plan-build');
const { computeReference, questionInputs } = require('./lib/reference');
const { renderReview } = require('./lib/plan-review');
const { outcomeFor, summaryLines } = require('./lib/plan-report');

const A2 = path.join(__dirname, '..', 'eval', 'a2');
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const BASE = process.platform === 'win32' ? 'D:/a2-pilot-test' : path.join(os.tmpdir(), 'a2-pilot-test');
const insideRepo = (p) => { const rel = path.relative(REPO_ROOT, path.resolve(p)); return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel)); };

function parseArgs(argv) {
  const args = { records: `${BASE}/out`, repos: `${BASE}/repos`, out: `${BASE}/plans`, region: DEFAULT_REGION, bucket: DEFAULT_BUCKET };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--refresh-reference') args.refreshReference = true;
    else if (a === '--timing') args.timing = true;
    else if (['--records', '--repos', '--out', '--only', '--workers', '--env', '--table', '--bucket', '--region'].includes(a)) { args[a.slice(2)] = argv[i + 1]; i += 1; } else throw new Error(`unknown argument ${a}`);
  }
  return args;
}

/** The same docker with the calls counted and timed (docker time adds up the calls, which can overlap). */
function timed(docker) {
  const stats = { runInputs: { n: 0, ms: 0 }, runPlain: { n: 0, ms: 0 } };
  const wrap = (name) => async (args) => { const t = Date.now(); try { return await docker[name](args); } finally { stats[name].n += 1; stats[name].ms += Date.now() - t; } };
  return { size: docker.size, stats, runInputs: wrap('runInputs'), runPlain: wrap('runPlain'), cleanup: docker.cleanup };
}

/** The plan as it is stored in the table: no line text (a line of the student's code) outside the question texts. */
function planForRecord(plan) {
  return JSON.parse(JSON.stringify(plan, (key, value) => (key === 'lineText' ? undefined : value)));
}

async function loadRecords(args, store) {
  if (store) return (await store.scanAll()).map((record) => ({ record }));
  return fs.readdirSync(args.records).filter((f) => f.endsWith('.json')).map((f) => {
    const parsed = JSON.parse(fs.readFileSync(path.join(args.records, f), 'utf8'));
    return { record: parsed.record || parsed };
  });
}

/** The student's two files: from S3 (store) or from the local repository at the recorded commit. */
async function loadFiles(record, args, store) {
  if (!record.s3Keys) return null;
  if (store) return { header: await store.getFile(record.s3Keys.header), code: await store.getFile(record.s3Keys.source) };
  const gitDir = path.join(args.repos, `assignment-02-${record.githubUsername}`);
  return { header: git.showFile(gitDir, record.commitHash, 'functions.h'), code: git.showFile(gitDir, record.commitHash, 'functions.cpp') };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (insideRepo(args.out) || insideRepo(args.records) || insideRepo(args.repos)) throw new Error('plans, records and repositories must be outside the repo folder (the repo is public)');
  if (!dockerAvailable()) { console.error('Docker is not running. Start Docker Desktop and run this again.'); process.exit(2); }
  const store = args.env ? makeStore({ table: args.table || tableFor(args.env), bucket: args.bucket, region: args.region }) : null;
  const questions = JSON.parse(fs.readFileSync(path.join(A2, 'questions.json'), 'utf8'));
  const assets = { questions, officialHeader: fs.readFileSync(path.join(A2, 'reference', 'functions.h'), 'utf8'), driver: fs.readFileSync(path.join(A2, 'driver', 'main.cpp'), 'utf8') };
  fs.mkdirSync(args.out, { recursive: true });

  // reference answers, computed once and saved with the plans
  const refPath = path.join(args.out, 'reference.json');
  let reference;
  if (!args.refreshReference && fs.existsSync(refPath)) {
    reference = JSON.parse(fs.readFileSync(refPath, 'utf8'));
    // a reference from before an input was added to questions.json is out of date: compute it again
    const missing = questionInputs(questions).filter((i) => !reference.inputs[i.cmd]);
    if (missing.length) { console.log(`reference.json lacks ${missing.length} inputs of questions.json (e.g. "${missing[0].cmd}"): computing it again`); reference = null; }
  }
  if (!reference) {
    const docker = makeDocker();
    try { reference = await computeReference({ docker, questions }); } finally { docker.cleanup(); }
    fs.writeFileSync(refPath, JSON.stringify(reference, null, 2));
    console.log(`reference answers computed: ${refPath}`);
  }

  let loaded = await loadRecords(args, store);
  const everyone = loaded.map((l) => l.record);
  const outcomes = [];
  if (args.only) {
    const wanted = normalizeUsername(args.only);
    everyone.filter((r) => r.githubUsername !== wanted).forEach((r) => outcomes.push(outcomeFor(r, null, { selected: false })));
    loaded = loaded.filter((l) => l.record.githubUsername === wanted);
    if (loaded.length === 0) console.log(`No record for "${wanted}" among the ${everyone.length} records read.`);
  }
  console.log(`${everyone.length} records read${store ? ` from ${store.table}` : ''}`);
  loaded.sort((a, b) => (a.record.importId < b.record.importId ? -1 : 1));

  const plans = [];
  const records = {};
  for (const { record } of loaded) {
    records[record.importId] = record;
    const prefix = `  ${record.githubUsername} (${record.status}) ... `;
    let plan;
    if (!PLANNABLE.has(record.status)) plan = { version: 5, importId: record.importId, githubUsername: record.githubUsername, status: record.status, noPlan: `status ${record.status}: there is no code to ask about`, questions: [], notes: [], log: [] };
    else {
      const files = await loadFiles(record, args, store);
      if (!files || files.code === null) throw new Error(`${record.githubUsername}: the code could not be read`);
      const pool = makeDockerPool({ workers: Number(args.workers) || 6 });
      const docker = args.timing ? timed(pool) : pool;
      const started = Date.now();
      try {
        plan = await buildPlan({ record, code: files.code, studentHeader: files.header, assets, reference, docker });
      } finally { pool.cleanup(); }
      if (args.timing) console.log(`    ${record.githubUsername}: ${((Date.now() - started) / 1000).toFixed(1)} s, ${docker.stats.runInputs.n} runInputs (${(docker.stats.runInputs.ms / 1000).toFixed(0)} s of docker time), ${docker.stats.runPlain.n} runPlain (${(docker.stats.runPlain.ms / 1000).toFixed(0)} s), ${pool.size} workers`);
    }
    fs.writeFileSync(path.join(args.out, `${record.importId}.json`), JSON.stringify(plan, null, 2));
    const written = Boolean(store && !plan.noPlan);
    if (written) await store.setPlan(record.importId, planForRecord(plan));
    plans.push(plan);
    outcomes.push(outcomeFor(record, plan, { written }));
    console.log(prefix + (plan.noPlan ? `NO PLAN: ${plan.noPlan}` : `${plan.questions.length} questions${written ? ', plan written' : ''}${plan.log.length ? `, ${plan.log.length} log lines` : ''}`));
  }
  plans.sort((a, b) => (a.githubUsername < b.githubUsername ? -1 : 1));
  fs.writeFileSync(path.join(args.out, 'plan-review.md'), renderReview(plans, { records }));
  console.log(`\n${summaryLines(everyone, outcomes).join('\n')}`);
  console.log(`\nplans and plan-review.md in ${args.out}${store ? `; plan written to the ${args.env} records` : ' (local only)'}`);
}

module.exports = { parseArgs, planForRecord };

if (require.main === module) main().catch((error) => { console.error(error.message); process.exit(1); });

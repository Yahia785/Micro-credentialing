#!/usr/bin/env node
// Adds ONE student's repository to dev and builds its plan, without touching any other record.
//
//   node scripts/a2-import/add-one.js --repo D:/a2-pilot-test/repos/compe-assignment-02-tessa
//   node scripts/a2-import/add-one.js --repo D:/a2-pilot-test/repos/compe-assignment-02-tessa --print     (only prints the two commands)
//
// 1. import.js on that one repository folder, with a deadline far in the future, so the LATEST commit is the version imported even when it
//    was made after the test deadline. A username that is already in the table is skipped by import.js (delete it first).
// 2. plan.js --env dev --only <username>: the plan is written to that one record only (the other records are read, not changed). Its local files
//    and plan-review.md go to D:/a2-pilot-test/plans-one (--out), so the review of the other plans is not overwritten.
//
// Dev only. Needs Docker and your AWS credentials, like the two scripts it runs. Never put a real student's repository inside this repo.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const git = require('./lib/git');
const { normalizeUsername } = require('./lib/common');

const FAR_DEADLINE = '2099-12-31T23:59:59Z';
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');

function parseArgs(argv) {
  const args = { env: 'dev', deadline: FAR_DEADLINE, workers: '6', out: process.platform === 'win32' ? 'D:/a2-pilot-test/plans-one' : path.join(require('os').tmpdir(), 'a2-pilot-test', 'plans-one') };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--print') args.print = true;
    else if (['--repo', '--env', '--deadline', '--roster', '--workers', '--out'].includes(a)) {
      if (i + 1 >= argv.length) throw new Error(`${a} needs a value`);
      args[a.slice(2)] = argv[i + 1];
      i += 1;
    } else throw new Error(`unknown argument ${a}`);
  }
  if (!args.repo) throw new Error('--repo is required: the folder of one repository, e.g. D:/a2-pilot-test/repos/compe-assignment-02-tessa');
  if (args.env !== 'dev') throw new Error('this script writes to dev only');
  return args;
}

/** The username of a repository folder and the two commands (as argument lists for node). Pure apart from reading the folder. */
function commandsFor(args, { exists = fs.existsSync, isGit = git.isGitDir } = {}) {
  const repo = path.resolve(args.repo);
  const rel = path.relative(REPO_ROOT, repo);
  if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) throw new Error('the repository must be outside this repo folder (it is public)');
  if (!exists(repo) || !isGit(repo)) throw new Error(`${repo} is not a git repository folder`);
  const name = path.basename(repo);
  if (!/assignment-02-.+$/i.test(name)) throw new Error(`the folder name must end with assignment-02-<username> (got ${name})`);
  const username = normalizeUsername(git.usernameFromRepoName(name));
  const importArgs = [path.join(__dirname, 'import.js'), '--repos', repo, '--deadline', args.deadline, '--env', 'dev', ...(args.roster ? ['--roster', args.roster] : [])];
  const planArgs = [path.join(__dirname, 'plan.js'), '--env', 'dev', '--only', username, '--workers', String(args.workers), '--out', args.out];
  return { username, importArgs, planArgs };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const { username, importArgs, planArgs } = commandsFor(args);
  const show = (list) => `node ${list.map((x) => (/\s/.test(x) ? `"${x}"` : x)).join(' ')}`;
  console.log(`1. ${show(importArgs)}\n2. ${show(planArgs)}`);
  if (args.print) return;
  for (const list of [importArgs, planArgs]) {
    const r = spawnSync(process.execPath, list, { stdio: 'inherit' });
    if (r.status !== 0) { console.error(`stopped: ${path.basename(list[0])} failed for ${username}`); process.exit(r.status || 1); }
  }
}

module.exports = { parseArgs, commandsFor, FAR_DEADLINE };

if (require.main === module) { try { main(); } catch (error) { console.error(error.message); process.exit(1); } }

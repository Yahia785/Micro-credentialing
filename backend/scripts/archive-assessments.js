#!/usr/bin/env node
/**
 * Archive old assessments (data stays in the database, only hidden).
 *
 *   node scripts/archive-assessments.js --list                          id, title, archived, hidden, submission count
 *   node scripts/archive-assessments.js --archive <id> [--yes]
 *   node scripts/archive-assessments.js --unarchive <id> [--yes]
 *   node scripts/archive-assessments.js --archive-all-except <id> [--yes]   archive every other assessment (several --archive-all-except allowed)
 *
 * An archived assessment is never shown to students (lists and direct links) and is left out of the admin lists unless "Show archived" is on.
 * Submissions, credentials and recordings are not touched; issued credentials keep working. Without --yes nothing is written.
 * The Milestones table is shared by dev and production. Needs AWS credentials for the dev account.
 */
const path = require('path');

const DEV = Object.freeze({ region: 'us-east-1', milestones: 'Milestones', submissions: 'Submissions' });

function parseArgs(argv) {
  const args = { archive: [], unarchive: [], except: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const value = () => {
      i += 1;
      if (i >= argv.length || argv[i].startsWith('--')) throw new Error(`${a} needs a value`);
      return argv[i];
    };
    if (a === '--list') args.list = true;
    else if (a === '--yes') args.yes = true;
    else if (a === '--archive') args.archive.push(value());
    else if (a === '--unarchive') args.unarchive.push(value());
    else if (a === '--archive-all-except') args.except.push(value());
    else if (a === '--profile') args.profile = value();
    else throw new Error(`Unknown option ${a}`);
  }
  if (!args.list && !args.archive.length && !args.unarchive.length && !args.except.length) throw new Error('Nothing to do: give --list, --archive, --unarchive or --archive-all-except');
  return args;
}

/**
 * The changes the options ask for: [{ milestoneId, title, archived }] for items whose flag would change. Pure, so it can be tested.
 * An id that does not exist is an error, so a typo cannot archive everything (--archive-all-except with a wrong id).
 */
function plannedChanges(milestones, { archive = [], unarchive = [], except = [] }) {
  const ids = new Set(milestones.map((m) => m.milestoneId));
  [...archive, ...unarchive, ...except].forEach((id) => {
    if (!ids.has(id)) throw new Error(`No assessment with id ${id}`);
  });
  const target = new Map();
  archive.forEach((id) => target.set(id, true));
  unarchive.forEach((id) => target.set(id, false));
  if (except.length) milestones.forEach((m) => { if (!except.includes(m.milestoneId)) target.set(m.milestoneId, true); });
  return milestones
    .filter((m) => target.has(m.milestoneId) && (m.archived === true) !== target.get(m.milestoneId))
    .map((m) => ({ milestoneId: m.milestoneId, title: m.title, archived: target.get(m.milestoneId) }));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.profile) process.env.AWS_PROFILE = args.profile;
  process.env.AWS_REGION = DEV.region;
  process.env.MILESTONES_TABLE = DEV.milestones;

  const sharedRequire = require('module').createRequire(path.join(__dirname, '../shared/nodejs/package.json'));
  const { DynamoDBClient } = sharedRequire('@aws-sdk/client-dynamodb');
  const { DynamoDBDocumentClient, ScanCommand } = sharedRequire('@aws-sdk/lib-dynamodb');
  const doc = DynamoDBDocumentClient.from(new DynamoDBClient({ region: DEV.region }));
  const { getAllMilestones, updateMilestone } = require('../shared/nodejs/db/milestones');

  const milestones = await getAllMilestones();
  let counts = {};
  if (args.list) {
    let lastKey;
    do {
      const result = await doc.send(new ScanCommand({ TableName: DEV.submissions, ProjectionExpression: 'milestoneId', ...(lastKey && { ExclusiveStartKey: lastKey }) }));
      (result.Items || []).forEach((item) => { counts[item.milestoneId] = (counts[item.milestoneId] || 0) + 1; });
      lastKey = result.LastEvaluatedKey;
    } while (lastKey);
  }
  await execute(args, { milestones, counts, update: (id, updates) => updateMilestone(id, updates), print: console.log });
}

/** Does what the options ask for, writing only with --yes. The database calls are passed in, so a dry run can be tested. */
async function execute(args, { milestones, counts = {}, update, print }) {
  const sorted = [...milestones].sort((a, b) => String(a.title).localeCompare(String(b.title)));
  if (args.list) {
    print('id	title	archived	hidden	submissions');
    sorted.forEach((m) => print([m.milestoneId, m.title, m.archived === true, m.isHidden === true, counts[m.milestoneId] || 0].join('	')));
    if (!args.archive.length && !args.unarchive.length && !args.except.length) return [];
  }

  const changes = plannedChanges(sorted, args);
  if (!changes.length) {
    print('Nothing to change.');
    return changes;
  }
  changes.forEach((c) => print(`${c.archived ? 'ARCHIVE' : 'UNARCHIVE'}	${c.milestoneId}	${c.title}`));
  if (args.yes !== true) {
    print(`DRY RUN: nothing is written (add --yes to write ${changes.length} change${changes.length === 1 ? '' : 's'})`);
    return changes;
  }
  for (const c of changes) await update(c.milestoneId, { archived: c.archived });
  print(`Updated ${changes.length}.`);
  return changes;
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`Error: ${error.message}`);
    process.exit(1);
  });
}

module.exports = { parseArgs, plannedChanges, execute };

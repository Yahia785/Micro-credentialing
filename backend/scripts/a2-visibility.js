#!/usr/bin/env node
/**
 * Who can see the "Code Interview" assessment (the interview-only assessment of the A2 pilot).
 *
 *   node scripts/a2-visibility.js --status                          hidden or live, and how many preview users
 *   node scripts/a2-visibility.js --add-preview <email|userId> --yes        add a user to the preview list (several --add-preview allowed)
 *   node scripts/a2-visibility.js --remove-preview <email|userId> --yes
 *   node scripts/a2-visibility.js --go-live --yes                   everyone can see it (isHidden false)
 *   node scripts/a2-visibility.js --hide --yes                      hidden again (admins and the preview list only)
 *
 * Without --yes it prints what it would change and writes nothing. The Milestones table is shared by dev and production, so going live
 * is going live everywhere that table is read. Needs AWS credentials for the dev account. Prints no names or emails.
 */
const path = require('path');

const DEV = Object.freeze({ region: 'us-east-1', milestones: 'Milestones', users: 'Users' });
const TITLE = 'Code Interview';

function parseArgs(argv) {
  const args = { add: [], remove: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const value = () => {
      i += 1;
      if (i >= argv.length || argv[i].startsWith('--')) throw new Error(`${a} needs a value`);
      return argv[i];
    };
    if (a === '--status') args.status = true;
    else if (a === '--go-live') args.goLive = true;
    else if (a === '--hide') args.hide = true;
    else if (a === '--yes') args.yes = true;
    else if (a === '--add-preview') args.add.push(value());
    else if (a === '--remove-preview') args.remove.push(value());
    else if (a === '--profile') args.profile = value();
    else throw new Error(`Unknown option ${a}`);
  }
  if (args.goLive && args.hide) throw new Error('Use --go-live or --hide, not both');
  if (!args.status && !args.goLive && !args.hide && !args.add.length && !args.remove.length) throw new Error('Nothing to do: give --status, --add-preview, --remove-preview, --go-live or --hide');
  return args;
}

/** What the milestone's visibility fields become. Pure, so it can be tested. */
function nextVisibility(current, { add = [], remove = [], goLive, hide }) {
  const preview = new Set(Array.isArray(current.previewUserIds) ? current.previewUserIds : []);
  add.forEach((id) => preview.add(id));
  remove.forEach((id) => preview.delete(id));
  return { isHidden: goLive ? false : hide ? true : current.isHidden === true, previewUserIds: [...preview] };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.profile) process.env.AWS_PROFILE = args.profile;
  process.env.AWS_REGION = DEV.region;
  process.env.MILESTONES_TABLE = DEV.milestones;
  process.env.USERS_TABLE = DEV.users;

  const sharedRequire = require('module').createRequire(path.join(__dirname, '../shared/nodejs/package.json'));
  const { DynamoDBClient } = sharedRequire('@aws-sdk/client-dynamodb');
  const { DynamoDBDocumentClient, ScanCommand } = sharedRequire('@aws-sdk/lib-dynamodb');
  const doc = DynamoDBDocumentClient.from(new DynamoDBClient({ region: DEV.region }));
  const { getAllMilestones, updateMilestone } = require('../shared/nodejs/db/milestones');
  const { resolveUsers } = require('./seed-tank-assessment');

  const lookupByEmail = async (email) => {
    let lastKey;
    do {
      const result = await doc.send(new ScanCommand({
        TableName: DEV.users,
        FilterExpression: 'email IN (:a, :b)',
        ExpressionAttributeValues: { ':a': email, ':b': email.toLowerCase() },
        ProjectionExpression: 'userId',
        ...(lastKey && { ExclusiveStartKey: lastKey }),
      }));
      if (result.Items && result.Items.length) return result.Items[0].userId;
      lastKey = result.LastEvaluatedKey;
    } while (lastKey);
    return null;
  };

  const milestone = (await getAllMilestones()).find((m) => m.title === TITLE && m.interview && m.interview.interviewOnly === true);
  if (!milestone) throw new Error(`No interview-only assessment titled "${TITLE}" was found`);

  const next = nextVisibility(milestone, { add: await resolveUsers(args.add, lookupByEmail), remove: await resolveUsers(args.remove, lookupByEmail), goLive: args.goLive, hide: args.hide });
  console.log(`${TITLE} (${milestone.milestoneId}): ${milestone.isHidden ? 'hidden' : 'LIVE'}, ${(milestone.previewUserIds || []).length} preview users`);
  if (args.status && !args.add.length && !args.remove.length && !args.goLive && !args.hide) return;
  console.log(`After: ${next.isHidden ? 'hidden' : 'LIVE'}, ${next.previewUserIds.length} preview users`);
  if (args.yes !== true) {
    console.log('DRY RUN: nothing is written (add --yes to write)');
    return;
  }
  await updateMilestone(milestone.milestoneId, next);
  console.log('Updated.');
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`Error: ${error.message}`);
    process.exit(1);
  });
}

module.exports = { parseArgs, nextVisibility };

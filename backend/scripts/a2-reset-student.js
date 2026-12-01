#!/usr/bin/env node
/**
 * Admin only: let a TEST account go through the student path of the Code Interview again.
 *
 *   node scripts/a2-reset-student.js --email <email> --test-emails <a@x.edu,b@y.edu> [--yes]
 *
 * It removes, for that one user: the student interview (inta_<userId>: its META and turn items), the "username not found" items
 * (a2nf_<userId>), the claim on the imported record (claimedBy, claimedAt are removed; the record itself is kept) and the agent run counter of
 * that interview (agent#<userId>#inta_<userId> in RunUsage-dev: the interview id never changes, so without this the counts of earlier attempts
 * add up and the runs of the next attempt are refused). Recordings already uploaded to S3 are not touched.
 *
 * Safety: --email must be in the --test-emails list given on the same command line, otherwise nothing runs. Without --yes it prints what
 * it would remove and writes nothing. It removes only items whose key starts with inta_ / a2nf_ plus that user's id.
 * Dev only (Interviews-dev, ImportedSubmissions-dev, RunUsage-dev, Users). Needs AWS credentials for the dev account.
 */
const path = require('path');

const DEV = Object.freeze({ region: 'us-east-1', users: 'Users', interviews: 'Interviews-dev', imported: 'ImportedSubmissions-dev', runUsage: 'RunUsage-dev' });

function parseArgs(argv) {
  const args = { testEmails: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const value = () => {
      i += 1;
      if (i >= argv.length || argv[i].startsWith('--')) throw new Error(`${a} needs a value`);
      return argv[i];
    };
    if (a === '--email') args.email = value();
    else if (a === '--test-emails') args.testEmails.push(...value().split(',').map((e) => e.trim()).filter(Boolean));
    else if (a === '--yes') args.yes = true;
    else if (a === '--profile') args.profile = value();
    else throw new Error(`Unknown option ${a}`);
  }
  if (!args.email) throw new Error('--email is required');
  if (!args.testEmails.length) throw new Error('--test-emails is required: the list of accounts this script may touch');
  return args;
}

const norm = (email) => String(email || '').trim().toLowerCase();

/** Refuses unless the email is on the list of test accounts. Pure, so it can be tested. */
function assertTestAccount(email, testEmails) {
  if (!norm(email).includes('@')) throw new Error('--email is not an email address');
  if (!testEmails.map(norm).includes(norm(email))) throw new Error('That email is not in --test-emails: refusing to touch it');
}

const interviewIdOf = (userId) => `inta_${userId}`;
const missIdOf = (userId) => `a2nf_${userId}`;
const counterKeyOf = (userId) => `agent#${userId}#${interviewIdOf(userId)}`;

/**
 * Does the reset. The database is passed in, so the dry run and the safety checks can be tested.
 * db: { findUserId(email), itemsOf(interviewId) -> [{interviewId, sk}], claimedImportId(userId), deleteItem(key), unclaim(importId, userId),
 *       counterOf(key) -> the count or null, deleteCounter(key) }
 */
async function reset({ email, testEmails, yes = false }, db, print = console.log) {
  assertTestAccount(email, testEmails);
  const userId = await db.findUserId(email);
  if (!userId) throw new Error('No user with that email was found in the Users table');

  const interviewItems = await db.itemsOf(interviewIdOf(userId));
  const missItems = await db.itemsOf(missIdOf(userId));
  const importId = await db.claimedImportId(userId);
  const counterKey = counterKeyOf(userId);
  const counter = db.counterOf ? await db.counterOf(counterKey) : null;
  const toDelete = [...interviewItems, ...missItems];
  // The keys come from queries on the exact ids above, but the prefix is checked again before anything is deleted.
  toDelete.forEach((key) => {
    if (key.interviewId !== interviewIdOf(userId) && key.interviewId !== missIdOf(userId)) throw new Error('Refusing to delete an item that is not this user\'s student item');
  });

  print(`User ${userId}: ${interviewItems.length} interview item(s), ${missItems.length} username-not-found item(s), ${importId ? `claim on record ${importId}` : 'no claim'}, ${counter === null ? 'no agent run counter' : `agent run counter at ${counter}`}`);
  if (!toDelete.length && !importId && counter === null) {
    print('Nothing to remove.');
    return { removed: 0, unclaimed: false, counterCleared: false };
  }
  if (!yes) {
    print('DRY RUN: nothing is written (add --yes to remove them)');
    return { removed: 0, unclaimed: false, counterCleared: false, dryRun: true };
  }
  for (const key of toDelete) await db.deleteItem(key);
  if (importId) await db.unclaim(importId, userId);
  if (counter !== null) await db.deleteCounter(counterKey);
  print(`Removed ${toDelete.length} item(s)${importId ? ' and the claim' : ''}${counter !== null ? ' and the agent run counter' : ''}.`);
  return { removed: toDelete.length, unclaimed: !!importId, counterCleared: counter !== null };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  assertTestAccount(args.email, args.testEmails);
  if (args.profile) process.env.AWS_PROFILE = args.profile;
  process.env.AWS_REGION = DEV.region;

  const sharedRequire = require('module').createRequire(path.join(__dirname, '../shared/nodejs/package.json'));
  const { DynamoDBClient } = sharedRequire('@aws-sdk/client-dynamodb');
  const { DynamoDBDocumentClient, ScanCommand, QueryCommand, DeleteCommand, UpdateCommand, GetCommand } = sharedRequire('@aws-sdk/lib-dynamodb');
  const doc = DynamoDBDocumentClient.from(new DynamoDBClient({ region: DEV.region }));

  const db = {
    async findUserId(email) {
      let lastKey;
      do {
        const result = await doc.send(new ScanCommand({
          TableName: DEV.users,
          FilterExpression: 'email IN (:a, :b)',
          ExpressionAttributeValues: { ':a': email, ':b': norm(email) },
          ProjectionExpression: 'userId',
          ...(lastKey && { ExclusiveStartKey: lastKey }),
        }));
        if (result.Items && result.Items.length) return result.Items[0].userId;
        lastKey = result.LastEvaluatedKey;
      } while (lastKey);
      return null;
    },
    async itemsOf(interviewId) {
      const keys = [];
      let lastKey;
      do {
        const result = await doc.send(new QueryCommand({
          TableName: DEV.interviews,
          KeyConditionExpression: 'interviewId = :i',
          ExpressionAttributeValues: { ':i': interviewId },
          ProjectionExpression: 'interviewId, sk',
          ...(lastKey && { ExclusiveStartKey: lastKey }),
        }));
        keys.push(...(result.Items || []));
        lastKey = result.LastEvaluatedKey;
      } while (lastKey);
      return keys;
    },
    async claimedImportId(userId) {
      const result = await doc.send(new QueryCommand({
        TableName: DEV.imported,
        IndexName: 'ClaimedByIndex',
        KeyConditionExpression: 'claimedBy = :u',
        ExpressionAttributeValues: { ':u': userId },
        ProjectionExpression: 'importId',
      }));
      return result.Items && result.Items[0] ? result.Items[0].importId : null;
    },
    async deleteItem(key) {
      await doc.send(new DeleteCommand({ TableName: DEV.interviews, Key: { interviewId: key.interviewId, sk: key.sk } }));
    },
    async counterOf(key) {
      const result = await doc.send(new GetCommand({ TableName: DEV.runUsage, Key: { pk: key } }));
      return result.Item ? Number(result.Item.count) || 0 : null;
    },
    async deleteCounter(key) {
      await doc.send(new DeleteCommand({ TableName: DEV.runUsage, Key: { pk: key } }));
    },
    async unclaim(importId, userId) {
      await doc.send(new UpdateCommand({
        TableName: DEV.imported,
        Key: { importId },
        UpdateExpression: 'REMOVE claimedBy, claimedAt',
        ConditionExpression: 'claimedBy = :u',
        ExpressionAttributeValues: { ':u': userId },
      }));
    },
  };

  await reset({ email: args.email, testEmails: args.testEmails, yes: args.yes === true }, db);
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`Error: ${error.message}`);
    process.exit(1);
  });
}

module.exports = { parseArgs, assertTestAccount, reset, interviewIdOf, missIdOf, counterKeyOf };

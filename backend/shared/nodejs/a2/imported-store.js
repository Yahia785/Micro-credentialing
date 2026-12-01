/**
 * Read access to the A2 pilot's imported submissions: the record (with its plan) from the ImportedSubmissions table and the student's two
 * files from S3 (a2-pilot/<importId>/). Read only: the import scripts write them. Only keys under a2-pilot/ are ever read.
 *
 * The record holds the GitHub username. It is read here only to show an admin who a practice record is; it is never copied into an
 * interview, a log line or a model request (see plan-config.js, which removes it from the plan).
 */
const { NotFoundError, ValidationError } = require('../utils/errors');

const S3_PREFIX = 'a2-pilot';
const IMPORT_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const tableName = () => process.env.IMPORTED_SUBMISSIONS_TABLE;
const bucketName = () => process.env.PROCTORING_BUCKET_NAME || 'micro-credentialing-recordings';

let clients;
function realClients() {
  if (!clients) {
    const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
    const ddb = require('@aws-sdk/lib-dynamodb');
    const s3 = require('@aws-sdk/client-s3');
    clients = {
      ddb: {
        client: ddb.DynamoDBDocumentClient.from(new DynamoDBClient({})),
        GetCommand: ddb.GetCommand, ScanCommand: ddb.ScanCommand, QueryCommand: ddb.QueryCommand, UpdateCommand: ddb.UpdateCommand,
      },
      s3: { client: new s3.S3Client({}), GetObjectCommand: s3.GetObjectCommand },
    };
  }
  return clients;
}

/** The two S3 keys of one import. The importId must be a UUID, so a key can never leave a2-pilot/<importId>/. */
function keysFor(importId) {
  if (typeof importId !== 'string' || !IMPORT_ID_PATTERN.test(importId)) throw new ValidationError('importId must be an import id');
  return { header: `${S3_PREFIX}/${importId}/functions.h`, source: `${S3_PREFIX}/${importId}/functions.cpp` };
}

/** One record, or a NotFoundError. */
async function getRecord(importId, { ddb = realClients().ddb } = {}) {
  keysFor(importId);
  const result = await ddb.client.send(new ddb.GetCommand({ TableName: tableName(), Key: { importId } }));
  if (!result.Item) throw new NotFoundError('Imported submission');
  return result.Item;
}

/** The GitHub usernames of some records: { importId: username }. Only that one field is read (an admin list shows who a student is). */
async function getUsernames(importIds, { ddb = realClients().ddb } = {}) {
  const found = {};
  await Promise.all(importIds.map(async (importId) => {
    keysFor(importId);
    const result = await ddb.client.send(new ddb.GetCommand({ TableName: tableName(), Key: { importId }, ProjectionExpression: 'githubUsername' }));
    if (result.Item && result.Item.githubUsername) found[importId] = result.Item.githubUsername;
  }));
  return found;
}

/** The text of one stored file (null when there is none). */
async function getFile(key, { s3 = realClients().s3 } = {}) {
  if (typeof key !== 'string' || !key.startsWith(`${S3_PREFIX}/`) || key.includes('..')) throw new Error('refusing to read an S3 key outside a2-pilot/');
  try {
    const result = await s3.client.send(new s3.GetObjectCommand({ Bucket: bucketName(), Key: key }));
    return await result.Body.transformToString('utf-8');
  } catch (error) {
    if (error && (error.name === 'NoSuchKey' || error.name === 'NotFound')) return null;
    throw error;
  }
}

/** The student's functions.cpp and functions.h (header is null when the student has none stored). */
async function getCode(importId, deps = {}) {
  const keys = keysFor(importId);
  const [source, header] = await Promise.all([getFile(keys.source, deps), getFile(keys.header, deps)]);
  return { code: source, header };
}

/** Every record as { importId, githubUsername, status, hasPlan } for an admin to choose from. Only these fields are read. */
async function listRecords({ ddb = realClients().ddb } = {}) {
  const items = [];
  let lastKey;
  do {
    const result = await ddb.client.send(new ddb.ScanCommand({
      TableName: tableName(),
      ProjectionExpression: 'importId, githubUsername, #status, #plan.version, #plan.noPlan',
      ExpressionAttributeNames: { '#status': 'status', '#plan': 'plan' },
      ...(lastKey && { ExclusiveStartKey: lastKey }),
    }));
    items.push(...(result.Items || []));
    lastKey = result.LastEvaluatedKey;
  } while (lastKey);
  return items
    .map((item) => ({
      importId: item.importId,
      githubUsername: item.githubUsername,
      status: item.status,
      hasPlan: !!(item.plan && item.plan.version && !item.plan.noPlan),
    }))
    .sort((a, b) => String(a.githubUsername).localeCompare(String(b.githubUsername)));
}

/** GitHub usernames are stored trimmed and lowercase by the import; a typed one is matched the same way (case does not matter). */
const normalizeUsername = (name) => String(name === undefined || name === null ? '' : name).trim().toLowerCase();

/** The record of one GitHub username (GithubUsernameIndex), or null. Only the fields the student flow needs. */
async function findByUsername(username, { ddb = realClients().ddb } = {}) {
  const wanted = normalizeUsername(username);
  if (!wanted) return null;
  const result = await ddb.client.send(new ddb.QueryCommand({
    TableName: tableName(),
    IndexName: 'GithubUsernameIndex',
    KeyConditionExpression: 'githubUsername = :u',
    ExpressionAttributeValues: { ':u': wanted },
    Limit: 1,
  }));
  const item = (result.Items || [])[0];
  return item ? { importId: item.importId, status: item.status, commitHash: item.commitHash || null, commitDate: item.commitDate || null, hasPlan: !!(item.plan && item.plan.version && !item.plan.noPlan) } : null;
}

/** The importId this user linked (ClaimedByIndex), or null. */
async function findClaimedBy(userId, { ddb = realClients().ddb } = {}) {
  if (!userId) return null;
  const result = await ddb.client.send(new ddb.QueryCommand({
    TableName: tableName(),
    IndexName: 'ClaimedByIndex',
    KeyConditionExpression: 'claimedBy = :u',
    ExpressionAttributeValues: { ':u': userId },
    Limit: 1,
  }));
  const item = (result.Items || [])[0];
  return item ? item.importId : null;
}

/** Link a record to the user who said it is theirs. Nothing checks whether another account linked it too. */
async function claimRecord(importId, userId, now = Date.now(), { ddb = realClients().ddb } = {}) {
  keysFor(importId);
  await ddb.client.send(new ddb.UpdateCommand({
    TableName: tableName(),
    Key: { importId },
    UpdateExpression: 'SET claimedBy = :u, claimedAt = :at',
    ConditionExpression: 'attribute_exists(importId)',
    ExpressionAttributeValues: { ':u': userId, ':at': new Date(now).toISOString() },
  }));
}

module.exports = {
  getUsernames, normalizeUsername, findByUsername, findClaimedBy, claimRecord, getRecord, getFile, getCode, listRecords, keysFor, S3_PREFIX, IMPORT_ID_PATTERN };

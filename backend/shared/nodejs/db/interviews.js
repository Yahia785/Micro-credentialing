const crypto = require('crypto');
const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const {
  DynamoDBDocumentClient, GetCommand, QueryCommand, UpdateCommand, TransactWriteCommand, PutCommand, ScanCommand,
} = require('@aws-sdk/lib-dynamodb');
const { AppError } = require('../utils/errors');

const client = new DynamoDBClient({});
const dynamodb = DynamoDBDocumentClient.from(client);

const META_SK = 'META';
const TURN_PREFIX = 'T#';
const LOOKUP_MISS_PREFIX = 'NF#';

/** One interview per submission: the ID is derived, so a conditional put enforces it atomically. */
function interviewIdFor(submissionId) {
  return `int_${submissionId}`;
}

/** A practice interview (admin only) gets its own random ID, so it never collides with the one real interview of a submission. */
function practiceInterviewId() {
  return `intp_${crypto.randomUUID()}`;
}

function turnSk(position) {
  return `${TURN_PREFIX}${String(position).padStart(4, '0')}`;
}

/** Epoch seconds for the DynamoDB TTL attribute, or null when no retention period is configured. */
function expiresAtFor(now = Date.now()) {
  const days = Number(process.env.INTERVIEW_RETENTION_DAYS || 0);
  if (!Number.isFinite(days) || days <= 0) return null;
  return Math.floor(now / 1000) + Math.round(days * 86400);
}

function isConditionFailure(error) {
  if (error.name === 'ConditionalCheckFailedException') return true;
  return error.name === 'TransactionCanceledException'
    && (error.CancellationReasons || []).some((r) => r && r.Code === 'ConditionalCheckFailed');
}

function table() {
  return process.env.INTERVIEWS_TABLE;
}

/**
 * Create the interview and its first host turn together.
 * @throws {AppError} 409 when this submission already has an interview
 */
async function createInterview(meta, firstTurn) {
  const expiresAt = expiresAtFor(Date.parse(meta.startedAt));
  const withTtl = (item) => (expiresAt ? { ...item, expiresAt } : item);

  try {
    await dynamodb.send(new TransactWriteCommand({
      TransactItems: [
        {
          Put: {
            TableName: table(),
            Item: withTtl({ ...meta, sk: META_SK }),
            ConditionExpression: 'attribute_not_exists(interviewId)',
          },
        },
        {
          Put: {
            TableName: table(),
            Item: withTtl({ interviewId: meta.interviewId, sk: turnSk(1), ...firstTurn }),
          },
        },
      ],
    }));
  } catch (error) {
    if (isConditionFailure(error)) throw new AppError('An interview already exists for this submission', 409);
    throw error;
  }
  return meta;
}

async function getInterviewMeta(interviewId) {
  const result = await dynamodb.send(new GetCommand({
    TableName: table(),
    Key: { interviewId, sk: META_SK },
    ConsistentRead: true,
  }));
  return result.Item || null;
}

/** All turns of an interview in order. */
async function getInterviewTurns(interviewId) {
  const turns = [];
  let lastKey;
  do {
    const result = await dynamodb.send(new QueryCommand({
      TableName: table(),
      KeyConditionExpression: 'interviewId = :id AND begins_with(sk, :prefix)',
      ExpressionAttributeValues: { ':id': interviewId, ':prefix': TURN_PREFIX },
      ConsistentRead: true,
      ...(lastKey && { ExclusiveStartKey: lastKey }),
    }));
    turns.push(...(result.Items || []));
    lastKey = result.LastEvaluatedKey;
  } while (lastKey);
  return turns;
}

/** Every interview (real and practice) of a submission, oldest first. */
async function listInterviewsBySubmission(submissionId) {
  const items = [];
  let lastKey;
  do {
    const result = await dynamodb.send(new QueryCommand({
      TableName: table(),
      IndexName: 'SubmissionIdIndex',
      KeyConditionExpression: 'submissionId = :sid',
      ExpressionAttributeValues: { ':sid': submissionId },
      ...(lastKey && { ExclusiveStartKey: lastKey }),
    }));
    items.push(...(result.Items || []));
    lastKey = result.LastEvaluatedKey;
  } while (lastKey);
  return items.sort((a, b) => String(a.startedAt).localeCompare(String(b.startedAt)));
}

/** The real interview of a submission. Practice interviews are never returned: they do not count as the one interview. */
async function getInterviewBySubmission(submissionId) {
  const all = await listInterviewsBySubmission(submissionId);
  return all.find((item) => item.isPractice !== true) || null;
}

/**
 * Append turns and update the META counters in one transaction. The update only applies if
 * the interview is still in progress and nobody else has appended since `expectedTurnCount`,
 * so a double-submitted answer cannot produce duplicate or interleaved turns.
 *
 * @param {object} p
 * @param {string} p.interviewId
 * @param {number} p.expectedTurnCount turnCount that was read before the model was called
 * @param {object[]} p.turns turns to append, in order
 * @param {object} p.metaUpdates fields to set on META (counters, or status/endedAt/endReason)
 * @throws {AppError} 409 on a concurrent change
 */
async function appendTurns({ interviewId, expectedTurnCount, turns, metaUpdates, now = Date.now() }) {
  const expiresAt = expiresAtFor(now);
  const updates = { ...metaUpdates, turnCount: expectedTurnCount + turns.length, updatedAt: new Date(now).toISOString() };

  const names = { '#status': 'status' };
  const values = { ':expected': expectedTurnCount, ':inProgress': 'in_progress' };
  const sets = [];
  Object.entries(updates).forEach(([key, value], i) => {
    names[`#f${i}`] = key;
    values[`:v${i}`] = value;
    sets.push(`#f${i} = :v${i}`);
  });

  try {
    await dynamodb.send(new TransactWriteCommand({
      TransactItems: [
        {
          Update: {
            TableName: table(),
            Key: { interviewId, sk: META_SK },
            UpdateExpression: `SET ${sets.join(', ')}`,
            ConditionExpression: 'turnCount = :expected AND #status = :inProgress',
            ExpressionAttributeNames: names,
            ExpressionAttributeValues: values,
          },
        },
        ...turns.map((turn, i) => ({
          Put: {
            TableName: table(),
            Item: { interviewId, sk: turnSk(expectedTurnCount + i + 1), ...turn, ...(expiresAt && { expiresAt }) },
            ConditionExpression: 'attribute_not_exists(sk)',
          },
        })),
      ],
    }));
  } catch (error) {
    if (isConditionFailure(error)) throw new AppError('This interview was updated by another request. Please retry.', 409);
    throw error;
  }
}

/** Mark an in-progress interview as finished without adding turns. Returns false if it already ended. */
async function endInterview(interviewId, { status, endReason, now = Date.now(), extra = {} }) {
  const names = { '#status': 'status' };
  const values = {
    ':status': status,
    ':reason': endReason,
    ':endedAt': new Date(now).toISOString(),
    ':inProgress': 'in_progress',
  };
  let extraSet = '';
  Object.entries(extra).forEach(([field, value], i) => {
    names[`#x${i}`] = field;
    values[`:x${i}`] = value;
    extraSet += `, #x${i} = :x${i}`;
  });
  try {
    await dynamodb.send(new UpdateCommand({
      TableName: table(),
      Key: { interviewId, sk: META_SK },
      UpdateExpression: `SET #status = :status, endReason = :reason, endedAt = :endedAt, updatedAt = :endedAt${extraSet}`,
      ConditionExpression: '#status = :inProgress',
      ExpressionAttributeNames: names,
      ExpressionAttributeValues: values,
    }));
    return true;
  } catch (error) {
    if (isConditionFailure(error)) return false;
    throw error;
  }
}

/**
 * Start the clock of a real interview that has none yet: set startedAt and the deadline, once. Returns false when the clock already runs
 * (or the interview ended), so two tabs opening it at the same moment cannot move each other's deadline.
 */
async function startInterviewClock(interviewId, { startedAt, deadline, now = Date.now() }) {
  try {
    await dynamodb.send(new UpdateCommand({
      TableName: table(),
      Key: { interviewId, sk: META_SK },
      UpdateExpression: 'SET startedAt = :startedAt, deadline = :deadline, updatedAt = :updatedAt',
      ConditionExpression: '#status = :inProgress AND (attribute_not_exists(deadline) OR attribute_type(deadline, :nullType))',
      ExpressionAttributeNames: { '#status': 'status' },
      ExpressionAttributeValues: {
        ':startedAt': startedAt, ':deadline': deadline, ':updatedAt': new Date(now).toISOString(), ':inProgress': 'in_progress', ':nullType': 'NULL',
      },
    }));
    return true;
  } catch (error) {
    if (isConditionFailure(error)) return false;
    throw error;
  }
}

/**
 * The prepare step is done: store what it found on the META and on the first question's turn, in one transaction. It only applies while the
 * interview is still in progress and still waiting for it (prepareStatus "preparing"): if the student already opened the interview without
 * waiting ("skipped"), or left, nothing changes. Returns false then.
 * @param {{ metaUpdates: object, firstTurnUpdates?: object }} p  firstTurnUpdates may be empty (a failed step changes only the META)
 */
async function finishPrepare(interviewId, { metaUpdates, firstTurnUpdates = {}, now = Date.now() }) {
  const names = { '#status': 'status', '#prep': 'prepareStatus' };
  const values = { ':inProgress': 'in_progress', ':preparing': 'preparing', ':updatedAt': new Date(now).toISOString() };
  const sets = ['updatedAt = :updatedAt'];
  Object.entries(metaUpdates).forEach(([key, value], i) => {
    names[`#m${i}`] = key;
    values[`:m${i}`] = value;
    sets.push(`#m${i} = :m${i}`);
  });
  const items = [{
    Update: {
      TableName: table(),
      Key: { interviewId, sk: META_SK },
      UpdateExpression: `SET ${sets.join(', ')}`,
      ConditionExpression: '#status = :inProgress AND #prep = :preparing',
      ExpressionAttributeNames: names,
      ExpressionAttributeValues: values,
    },
  }];
  const turnEntries = Object.entries(firstTurnUpdates);
  if (turnEntries.length > 0) {
    const turnNames = {};
    const turnValues = {};
    const turnSets = turnEntries.map(([key, value], i) => {
      turnNames[`#t${i}`] = key;
      turnValues[`:t${i}`] = value;
      return `#t${i} = :t${i}`;
    });
    items.push({
      Update: {
        TableName: table(),
        Key: { interviewId, sk: turnSk(1) },
        UpdateExpression: `SET ${turnSets.join(', ')}`,
        ConditionExpression: 'attribute_exists(sk)',
        ExpressionAttributeNames: turnNames,
        ExpressionAttributeValues: turnValues,
      },
    });
  }
  try {
    await dynamodb.send(new TransactWriteCommand({ TransactItems: items }));
    return true;
  } catch (error) {
    if (isConditionFailure(error)) return false;
    throw error;
  }
}

/** The student opened the interview before the prepare step finished: mark it "skipped" so the step cannot change it any more. False when it is no longer "preparing". */
async function skipPrepare(interviewId, { now = Date.now() } = {}) {
  try {
    await dynamodb.send(new UpdateCommand({
      TableName: table(),
      Key: { interviewId, sk: META_SK },
      UpdateExpression: 'SET prepareStatus = :skipped, updatedAt = :updatedAt',
      ConditionExpression: 'prepareStatus = :preparing',
      ExpressionAttributeValues: { ':skipped': 'skipped', ':preparing': 'preparing', ':updatedAt': new Date(now).toISOString() },
    }));
    return true;
  } catch (error) {
    if (isConditionFailure(error)) return false;
    throw error;
  }
}

/** Replace the instructor's review stored on the interview. The agent's recorded checks are never touched. */
async function saveInterviewReview(interviewId, review) {
  try {
    await dynamodb.send(new UpdateCommand({
      TableName: table(),
      Key: { interviewId, sk: META_SK },
      UpdateExpression: 'SET #review = :review',
      ConditionExpression: 'attribute_exists(interviewId)',
      ExpressionAttributeNames: { '#review': 'review' },
      ExpressionAttributeValues: { ':review': review },
    }));
  } catch (error) {
    if (isConditionFailure(error)) throw new AppError('Interview not found', 404);
    throw error;
  }
  return review;
}

/** Replace the recording info stored on the interview (webcam and screen files of the whole session). */
async function saveRecording(interviewId, recording) {
  try {
    await dynamodb.send(new UpdateCommand({
      TableName: table(),
      Key: { interviewId, sk: META_SK },
      UpdateExpression: 'SET #recording = :recording',
      ConditionExpression: 'attribute_exists(interviewId)',
      ExpressionAttributeNames: { '#recording': 'recording' },
      ExpressionAttributeValues: { ':recording': recording },
    }));
  } catch (error) {
    if (isConditionFailure(error)) throw new AppError('Interview not found', 404);
    throw error;
  }
  return recording;
}

/** A username a student typed that matched no usable submission: kept for the admin list. */
async function saveLookupMiss({ userId, username, reason, milestoneId = null, now = Date.now() }) {
  const at = new Date(now).toISOString();
  const expiresAt = expiresAtFor(now);
  await dynamodb.send(new PutCommand({
    TableName: table(),
    Item: {
      interviewId: `a2nf_${userId}`,
      sk: `${LOOKUP_MISS_PREFIX}${at}#${crypto.randomBytes(3).toString('hex')}`,
      userId, username: String(username).slice(0, 100), reason, at,
      ...(milestoneId && { milestoneId }),
      ...(expiresAt && { expiresAt }),
    },
  }));
}

/** Every META item and every lookup miss (a small table: the admin list and the abandon sweep read it whole). */
async function scanMetaAndMisses() {
  const items = [];
  let lastKey;
  do {
    const result = await dynamodb.send(new ScanCommand({
      TableName: table(),
      FilterExpression: 'sk = :meta OR begins_with(sk, :miss)',
      ExpressionAttributeValues: { ':meta': META_SK, ':miss': LOOKUP_MISS_PREFIX },
      ...(lastKey && { ExclusiveStartKey: lastKey }),
    }));
    items.push(...(result.Items || []));
    lastKey = result.LastEvaluatedKey;
  } while (lastKey);
  return items;
}

module.exports = {
  saveLookupMiss,
  scanMetaAndMisses,
  LOOKUP_MISS_PREFIX,
  saveRecording,
  saveInterviewReview,
  startInterviewClock,
  finishPrepare,
  skipPrepare,
  interviewIdFor,
  practiceInterviewId,
  listInterviewsBySubmission,
  turnSk,
  expiresAtFor,
  createInterview,
  getInterviewMeta,
  getInterviewTurns,
  getInterviewBySubmission,
  appendTurns,
  endInterview,
};

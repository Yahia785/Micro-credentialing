/**
 * The student side of the interview-only flow (A2 pilot): see the assessment, link the submission to the account, take the interview once.
 *
 *   state   what this student has: a linked record, an interview and how it ended. An interview that is still "in progress" when the student
 *           comes back is not continued: it is finished as abandoned with the answers given so far.
 *   lookup  a typed GitHub username (any case) -> the record and its code, or "not found" (kept for the admin list)
 *   claim   "Yes, this is my code": links the record to the account (claimedBy, claimedAt). Nothing checks other accounts.
 *   start   creates the one interview of this student from the linked record, exactly like a practice interview, with a session key
 *   sweep   marks interviews abandoned whose time limit passed without a finish, even when the student never comes back
 *
 * Only IDs, counts and statuses are logged here: never usernames, answers or code.
 */
const interviews = require('../db/interviews');
const { getMilestone } = require('../db/milestones');
const { getUser } = require('../db/users');
const importedStore = require('../a2/imported-store');
const a2 = require('./a2-interview');
const interviewService = require('./interview-service');
const config = require('./a2-student-config');
const { viewerFor, canSeeProblem, isArchived } = require('../utils/assessment-view');
const log = require('../utils/logger');
const { AppError, ValidationError, NotFoundError } = require('../utils/errors');

const MAX_USERNAME_LENGTH = 100;

/** One interview per student: the ID is derived from the account, so a conditional put enforces it. */
const interviewIdForStudent = (userId) => `inta_${userId}`;

/** The assessment, if it is an interview-only one this caller may see (go-live switch or preview list). Otherwise a 404, as for any hidden problem. */
async function visibleAssessment(userId, milestoneId) {
  if (typeof milestoneId !== 'string' || !milestoneId) throw new ValidationError('milestoneId is required');
  const milestone = await getMilestone(milestoneId);
  if (!milestone) throw new NotFoundError('Assessment');
  const viewer = await viewerFor(userId);
  if (!canSeeProblem(milestone, userId, viewer)) throw new NotFoundError('Assessment');
  a2.assertInterviewOnlyAssessment(milestone);
  return milestone;
}

const viewOfInterview = (meta) => (meta
  ? { interviewId: meta.interviewId, status: meta.status, abandoned: meta.abandoned === true || meta.status === 'abandoned' }
  : null);

async function getState({ userId, milestoneId, now = Date.now() }) {
  const milestone = await visibleAssessment(userId, milestoneId);
  const interviewId = interviewIdForStudent(userId);
  let meta = await interviews.getInterviewMeta(interviewId);
  // Coming back to an interview that was not finished: it is not continued. It is submitted as it is, flagged abandoned.
  let justAbandoned = false;
  if (meta && meta.status === 'in_progress') {
    await interviewService.abandonInterview({ userId, interviewId, now });
    meta = await interviews.getInterviewMeta(interviewId);
    justAbandoned = !!meta && meta.status === 'abandoned';
  }
  const claimedImportId = await importedStore.findClaimedBy(userId);
  return {
    claimed: !!claimedImportId,
    interview: viewOfInterview(meta),
    justAbandoned,
    timeLimitMinutes: milestone.interview.timeLimitMinutes || null,
  };
}

async function lookup({ userId, milestoneId, username, now = Date.now() }) {
  await visibleAssessment(userId, milestoneId);
  if (typeof username !== 'string' || !importedStore.normalizeUsername(username)) throw new ValidationError('A GitHub username is required');
  if (username.length > MAX_USERNAME_LENGTH) throw new ValidationError('That GitHub username is too long');
  if (await importedStore.findClaimedBy(userId)) throw new AppError('Your submission is already linked to your account', 409);

  const record = await importedStore.findByUsername(username);
  if (!record || !record.hasPlan) {
    await interviews.saveLookupMiss({ userId, username: importedStore.normalizeUsername(username), reason: record ? 'no_interview_plan' : 'not_found', milestoneId, now });
    log.info('Student lookup found nothing', { userId, reason: record ? 'no_interview_plan' : 'not_found' });
    return { found: false, message: config.notFoundMessage() };
  }
  const files = await importedStore.getCode(record.importId);
  if (files.code === null) {
    await interviews.saveLookupMiss({ userId, username: importedStore.normalizeUsername(username), reason: 'no_code', milestoneId, now });
    return { found: false, message: config.notFoundMessage() };
  }
  return { found: true, importId: record.importId, code: files.code, codeVersion: a2.codeVersionOf(record) };
}

async function claim({ userId, milestoneId, importId, now = Date.now() }) {
  await visibleAssessment(userId, milestoneId);
  if (typeof importId !== 'string' || !importId) throw new ValidationError('importId is required');
  if (await importedStore.findClaimedBy(userId)) throw new AppError('Your submission is already linked to your account', 409);
  const record = await importedStore.getRecord(importId);
  if (!record.plan || !record.plan.version || record.plan.noPlan) throw new NotFoundError('Imported submission');
  await importedStore.claimRecord(importId, userId, now);
  log.info('Student linked a submission', { userId, importId });
  return { claimed: true };
}

async function start({ userId, milestoneId, now = Date.now(), invokePrepare }) {
  const milestone = await visibleAssessment(userId, milestoneId);
  const importId = await importedStore.findClaimedBy(userId);
  if (!importId) throw new AppError('Link your submission before starting the interview', 409);
  const record = await importedStore.getRecord(importId);

  const interviewId = interviewIdForStudent(userId);
  const runLimits = { timeLimitMs: milestone.timeLimit || 5000, memoryLimitKb: milestone.memoryLimit || 256000 };
  const sessionKey = interviewService.newSessionKey();
  const { meta, firstTurn, result } = a2.newImportedInterview({ interviewId, record, milestone, userId, isPractice: false, now, runLimits });
  meta.sessionKeyHash = interviewService.hashKey(sessionKey);
  try {
    await interviews.createInterview(meta, firstTurn);
  } catch (error) {
    if (error.statusCode === 409 || error.status === 409) throw new AppError('You have already started your interview. It can be taken only once.', 409);
    throw error;
  }
  await interviewService.launchPrepareFor({ interviewId, invokePrepare });
  log.info('Student interview started', { interviewId, importId, milestoneId });
  return { ...result, sessionKey };
}

/** The time after which an unfinished interview is flagged: its deadline, or (a clock that never started) the time limit plus ten minutes from creation. */
function flagAfter(meta) {
  const limitMs = ((meta.configSnapshot && meta.configSnapshot.timeLimitMinutes) || 20) * 60000;
  const base = meta.deadline ? Date.parse(meta.deadline) : Date.parse(meta.startedAt) + limitMs + 10 * 60000;
  return base + config.SWEEP_GRACE_MS;
}

/** Flag every unfinished student interview-only interview whose time is up. Returns how many were flagged. */
async function sweep({ now = Date.now() } = {}) {
  const items = await interviews.scanMetaAndMisses();
  let flagged = 0;
  for (const meta of items) {
    if (meta.sk !== 'META' || !a2.isInterviewOnly(meta) || meta.isPractice === true || meta.status !== 'in_progress') continue;
    if (now <= flagAfter(meta)) continue;
    const ended = await interviews.endInterview(meta.interviewId, { status: 'abandoned', endReason: 'deadline_passed', now, extra: a2.abandonFields(meta, now) });
    if (ended) {
      flagged += 1;
      log.info('Interview flagged abandoned: time limit passed', { interviewId: meta.interviewId });
    }
  }
  return { flagged };
}

const STEP_ERROR = 'The checker could not decide (system error)';

/**
 * Admin: what needs a look. One row per not-found username, and one row per student interview with its problems:
 * abandoned, recording missing / failed / partial, steps where the checker had a system error.
 * Rows of an archived assessment are left out unless includeArchived is set; each row says whether its assessment is archived.
 */
async function listIssues({ includeArchived = false } = {}) {
  const items = await interviews.scanMetaAndMisses();
  const userIds = new Set();
  const rows = [];

  for (const item of items) {
    if (item.sk !== 'META') {
      userIds.add(item.userId);
      rows.push({ kind: 'not_found', milestoneId: item.milestoneId || null, userId: item.userId, at: item.at, interviewId: null, username: item.username, issues: [item.reason === 'no_interview_plan' ? 'Username found, but it has no interview plan' : item.reason === 'no_code' ? 'Username found, but its code is missing' : 'Username not found'] });
      continue;
    }
    if (!a2.isInterviewOnly(item) || item.isPractice === true) continue;
    const issues = [];
    if (item.status === 'abandoned') {
      const last = item.lastAnsweredStep;
      issues.push(`Abandoned${last ? `: last answered ${last.function}, ${last.step}` : ': nothing answered'}`);
    }
    if (item.status !== 'in_progress') {
      const recording = item.recording;
      if (!recording || recording.status === 'started') issues.push('Recording missing');
      else if (recording.status === 'failed') issues.push(`Recording failed${recording.errorMessage ? `: ${recording.errorMessage}` : ''}`);
      else if (recording.status === 'partial') issues.push('Recording partial (one file)');
    }
    const errorSteps = (item.a2Log || []).flatMap((q) => (q.path || []).filter((step) => step.systemError).map((step) => `${q.function}, ${step.step}`));
    if (errorSteps.length) issues.push(`${STEP_ERROR}: ${errorSteps.join('; ')}`);
    if (!issues.length) continue;
    userIds.add(item.userId);
    rows.push({ kind: 'interview', milestoneId: item.milestoneId || null, userId: item.userId, at: item.abandonedAt || item.endedAt || item.startedAt, interviewId: item.interviewId, username: null, issues });
  }

  const users = {};
  await Promise.all([...userIds].map(async (id) => {
    try {
      const user = await getUser(id);
      users[id] = user ? (user.name ? `${user.name} (${user.email || id})` : user.email || id) : id;
    } catch {
      users[id] = id;
    }
  }));
  const archived = new Set();
  await Promise.all([...new Set(rows.map((row) => row.milestoneId).filter(Boolean))].map(async (id) => {
    try {
      if (isArchived(await getMilestone(id))) archived.add(id);
    } catch {
      // an assessment that cannot be read is not treated as archived
    }
  }));
  return {
    rows: rows
      .map(({ milestoneId, ...row }) => ({ ...row, archived: archived.has(milestoneId), user: users[row.userId] || row.userId }))
      .filter((row) => includeArchived || !row.archived)
      .sort((a, b) => String(b.at).localeCompare(String(a.at))),
  };
}

module.exports = { getState, lookup, claim, start, sweep, listIssues, interviewIdForStudent, flagAfter };

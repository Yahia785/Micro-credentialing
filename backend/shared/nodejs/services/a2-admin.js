/**
 * Admin list of every student interview of the interview-only flow (A2 pilot), practice interviews left out: who, when, how it ended, whether the
 * recording arrived and how many answers were given. The GitHub username is read from the import record to show an admin who a student is; it
 * goes nowhere else. Only IDs, counts and statuses are logged.
 */
const interviews = require('../db/interviews');
const { getMilestone } = require('../db/milestones');
const { getUser } = require('../db/users');
const importedStore = require('../a2/imported-store');
const a2 = require('./a2-interview');
const { isArchived } = require('../utils/assessment-view');

/** What the admin reads: finished, abandoned or in progress. A finished interview whose time ran out says so. */
const statusOf = (item) => (item.status === 'abandoned' || item.abandoned === true ? 'abandoned' : item.status === 'in_progress' ? 'in progress' : 'finished');

/** The number of answers the student gave (every step of every function that has an answer). */
const answersIn = (log) => (Array.isArray(log) ? log : []).reduce((n, q) => n + (q.path || []).filter((step) => step.studentAnswer !== null && step.studentAnswer !== undefined).length, 0);

/**
 * @returns {Promise<{ rows: Array<{ interviewId: string, userId: string, email: string|null, name: string|null, githubUsername: string|null, startedAt: string|null,
 *   endedAt: string|null, status: 'finished'|'abandoned'|'in progress', timedOut: boolean, recording: string|null, answers: number, archived: boolean }> }>}
 */
async function listInterviews({ includeArchived = false } = {}) {
  const items = (await interviews.scanMetaAndMisses()).filter((item) => item.sk === 'META' && a2.isInterviewOnly(item) && item.isPractice !== true);
  const users = {};
  await Promise.all([...new Set(items.map((item) => item.userId))].map(async (id) => {
    try {
      users[id] = (await getUser(id)) || null;
    } catch {
      users[id] = null;
    }
  }));
  let usernames = {};
  try {
    usernames = await importedStore.getUsernames([...new Set(items.map((item) => item.importId).filter(Boolean))]);
  } catch {
    // the list is still useful without the GitHub usernames
  }
  const archived = new Set();
  await Promise.all([...new Set(items.map((item) => item.milestoneId).filter(Boolean))].map(async (id) => {
    try {
      if (isArchived(await getMilestone(id))) archived.add(id);
    } catch {
      // an assessment that cannot be read is not treated as archived
    }
  }));
  const rows = items
    .map((item) => {
      const user = users[item.userId];
      return {
        interviewId: item.interviewId,
        userId: item.userId,
        email: user && user.email ? user.email : null,
        name: user && user.name ? user.name : null,
        githubUsername: usernames[item.importId] || null,
        startedAt: item.startedAt || null,
        endedAt: item.endedAt || item.abandonedAt || null,
        status: statusOf(item),
        timedOut: item.status === 'timed_out',
        recording: item.recording && item.recording.status ? item.recording.status : null,
        answers: answersIn(item.a2Log),
        archived: archived.has(item.milestoneId),
      };
    })
    .filter((row) => includeArchived || !row.archived)
    .sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)));
  return { rows };
}

module.exports = { listInterviews, statusOf, answersIn };

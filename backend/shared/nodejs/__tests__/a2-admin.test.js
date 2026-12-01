// The admin list of every student interview: practice interviews and other interview kinds left out, one row per student interview, newest first,
// with the email, the GitHub username, how it ended, the recording and the number of answers. Admin only.
jest.mock('../db/interviews', () => ({ scanMetaAndMisses: jest.fn() }));
jest.mock('../db/milestones', () => ({ getMilestone: jest.fn() }));
jest.mock('../db/users', () => ({ getUser: jest.fn() }));
jest.mock('../a2/imported-store', () => ({ getUsernames: jest.fn() }));
jest.mock('../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));

const interviews = require('../db/interviews');
const { getMilestone } = require('../db/milestones');
const { getUser } = require('../db/users');
const importedStore = require('../a2/imported-store');
const { listInterviews, statusOf, answersIn } = require('../services/a2-admin');
const { handler } = require('../../../functions/a2/admin-interviews/index.js');

const meta = (over) => ({ sk: 'META', interviewOnly: true, isPractice: false, milestoneId: 'm1', importId: 'imp-1', startedAt: '2026-02-01T10:00:00.000Z', a2Log: [], ...over });

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, 'log').mockImplementation();
  jest.spyOn(console, 'error').mockImplementation();
  getUser.mockImplementation(async (id) => ({ userId: id, role: 'student', name: `Name ${id}`, email: `${id}@vt.edu` }));
  getMilestone.mockResolvedValue({ milestoneId: 'm1' });
  importedStore.getUsernames.mockResolvedValue({ 'imp-1': 'fakeuser01', 'imp-2': 'fakeuser02' });
});
afterEach(() => jest.restoreAllMocks());

describe('listInterviews', () => {
  it('has one row per student interview, newest first, with the fields the admin reads', async () => {
    interviews.scanMetaAndMisses.mockResolvedValue([
      meta({ interviewId: 'inta_u1', userId: 'u1', status: 'completed', endedAt: '2026-02-01T10:15:00.000Z', recording: { status: 'uploaded' }, a2Log: [{ path: [{ studentAnswer: 'a' }, { studentAnswer: 'b' }, { studentAnswer: null }] }, { path: [{ studentAnswer: 'c' }] }] }),
      meta({ interviewId: 'inta_u2', userId: 'u2', importId: 'imp-2', status: 'in_progress', startedAt: '2026-02-02T09:00:00.000Z' }),
    ]);
    const { rows } = await listInterviews();
    expect(rows.map((r) => r.interviewId)).toEqual(['inta_u2', 'inta_u1']);
    expect(rows[1]).toEqual({ interviewId: 'inta_u1', userId: 'u1', email: 'u1@vt.edu', name: 'Name u1', githubUsername: 'fakeuser01', startedAt: '2026-02-01T10:00:00.000Z', endedAt: '2026-02-01T10:15:00.000Z', status: 'finished', timedOut: false, recording: 'uploaded', answers: 3, archived: false });
    expect(rows[0]).toMatchObject({ status: 'in progress', recording: null, answers: 0, endedAt: null });
  });

  it('leaves out practice interviews, other kinds of interview and lookup misses', async () => {
    interviews.scanMetaAndMisses.mockResolvedValue([
      meta({ interviewId: 'inta_u1', userId: 'u1', status: 'completed' }),
      meta({ interviewId: 'practice-1', userId: 'admin', isPractice: true, status: 'completed' }),
      { sk: 'META', interviewId: 'other', userId: 'u3', status: 'completed', milestoneId: 'm1' },
      { sk: 'NF#2026', interviewId: 'a2nf_u4', userId: 'u4', username: 'x' },
    ]);
    expect((await listInterviews()).rows.map((r) => r.interviewId)).toEqual(['inta_u1']);
  });

  it('says abandoned, finished (also when time ran out) and in progress', () => {
    expect(statusOf({ status: 'abandoned' })).toBe('abandoned');
    expect(statusOf({ status: 'completed', abandoned: true })).toBe('abandoned');
    expect(statusOf({ status: 'timed_out' })).toBe('finished');
    expect(statusOf({ status: 'in_progress' })).toBe('in progress');
    expect(answersIn(undefined)).toBe(0);
  });

  it('shows that time ran out on a finished row, and the abandoned time as the end', async () => {
    interviews.scanMetaAndMisses.mockResolvedValue([
      meta({ interviewId: 'inta_u1', userId: 'u1', status: 'timed_out', endedAt: '2026-02-01T10:20:00.000Z' }),
      meta({ interviewId: 'inta_u2', userId: 'u2', importId: 'imp-2', status: 'abandoned', abandoned: true, endedAt: null, abandonedAt: '2026-02-01T11:00:00.000Z', startedAt: '2026-02-01T10:30:00.000Z' }),
    ]);
    const { rows } = await listInterviews();
    expect(rows.find((r) => r.userId === 'u1')).toMatchObject({ status: 'finished', timedOut: true });
    expect(rows.find((r) => r.userId === 'u2')).toMatchObject({ status: 'abandoned', endedAt: '2026-02-01T11:00:00.000Z' });
  });

  it('survives a user, a username or an assessment that cannot be read; archived assessments are left out unless asked', async () => {
    interviews.scanMetaAndMisses.mockResolvedValue([meta({ interviewId: 'inta_u1', userId: 'u1', status: 'completed' }), meta({ interviewId: 'inta_u2', userId: 'u2', milestoneId: 'old', status: 'completed' })]);
    getUser.mockRejectedValue(new Error('denied'));
    importedStore.getUsernames.mockRejectedValue(new Error('denied'));
    getMilestone.mockImplementation(async (id) => {
      if (id === 'old') return { milestoneId: 'old', archived: true };
      throw new Error('denied');
    });
    const plain = await listInterviews();
    expect(plain.rows.map((r) => r.interviewId)).toEqual(['inta_u1']);
    expect(plain.rows[0]).toMatchObject({ email: null, githubUsername: null });
    const all = await listInterviews({ includeArchived: true });
    expect(all.rows.find((r) => r.interviewId === 'inta_u2').archived).toBe(true);
  });
});

describe('the handler', () => {
  const event = () => ({ httpMethod: 'GET', path: '/a2/admin/interviews', queryStringParameters: null, requestContext: { authorizer: { claims: { sub: 'x' } } } });
  it('is admin only', async () => {
    getUser.mockReset().mockResolvedValue({ userId: 'x', role: 'student' });
    expect((await handler(event(), {})).statusCode).toBe(403);
    getUser.mockReset().mockResolvedValue({ userId: 'x', role: 'admin' });
    interviews.scanMetaAndMisses.mockResolvedValue([]);
    const res = await handler(event(), {});
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ rows: [] });
  });
});

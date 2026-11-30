// Archived assessments: never shown to students (lists, direct links, submitting), left out of admin lists unless asked for.
const mockGetAllMilestones = jest.fn();
const mockGetMilestone = jest.fn();
const mockGetUser = jest.fn();
const mockGetAllEmbedded = jest.fn();
const mockGetEmbedded = jest.fn();
const mockGetPending = jest.fn();
const mockGetCredentialsByUser = jest.fn();

jest.mock('../db/milestones', () => ({
  getMilestone: (...a) => mockGetMilestone(...a),
  getAllMilestones: (...a) => mockGetAllMilestones(...a),
}));
jest.mock('../db/users', () => ({ getUser: (...a) => mockGetUser(...a) }));
jest.mock('../db/testcases', () => ({ getTestCasesByMilestone: jest.fn().mockResolvedValue([]) }));
jest.mock('../db/embedded-assessments', () => ({
  getEmbeddedAssessment: (...a) => mockGetEmbedded(...a),
  getAllEmbeddedAssessments: (...a) => mockGetAllEmbedded(...a),
}));
jest.mock('../db/proctoring-reviews', () => ({ getPendingReviews: (...a) => mockGetPending(...a) }));
jest.mock('../db/credentials', () => ({ getCredentialsByUser: (...a) => mockGetCredentialsByUser(...a) }));

const { handler: milestonesGet } = require('../../../functions/milestones/get/index.js');
const { handler: embeddedGet } = require('../../../functions/embedded-assessments/get/index.js');
const { handler: pendingReviews } = require('../../../functions/credentials/get-pending-reviews/index.js');
const { handler: userCredentials } = require('../../../functions/credentials/get-user-credentials/index.js');
const { canSeeProblem } = require('../utils/assessment-view');
const { parseArgs, plannedChanges, execute } = require('../../../scripts/archive-assessments');

const rows = [
  { milestoneId: 'old', title: 'Old deployment', archived: true },
  { milestoneId: 'old-hidden', title: 'Old and hidden', archived: true, isHidden: true, previewUserIds: ['student'] },
  { milestoneId: 'new', title: 'Current' },
  { milestoneId: 'hidden', title: 'Hidden, not archived', isHidden: true },
];
const embedded = [
  { milestoneId: 'e-old', type: 'embedded', title: 'Old embedded', archived: true, rubric: [] },
  { milestoneId: 'e-new', type: 'embedded', title: 'Current embedded', rubric: [] },
];

const event = ({ path, pathParameters = null, query = null, userId }) => ({
  httpMethod: 'GET',
  path,
  pathParameters,
  queryStringParameters: query,
  requestContext: { authorizer: { claims: { sub: userId } } },
});
const asRole = (role) => mockGetUser.mockImplementation(async (id) => ({ userId: id, role, name: 'N', email: 'e' }));
const milestoneIds = (res) => JSON.parse(res.body).milestones.map((m) => m.milestoneId);

beforeEach(() => {
  jest.spyOn(console, 'log').mockImplementation();
  jest.spyOn(console, 'warn').mockImplementation();
  jest.spyOn(console, 'error').mockImplementation();
  mockGetAllMilestones.mockReset().mockResolvedValue(rows);
  mockGetMilestone.mockReset().mockImplementation(async (id) => [...rows, ...embedded].find((r) => r.milestoneId === id));
  mockGetAllEmbedded.mockReset().mockResolvedValue(embedded);
  mockGetEmbedded.mockReset().mockImplementation(async (id) => embedded.find((r) => r.milestoneId === id));
  mockGetUser.mockReset();
});
afterEach(() => jest.restoreAllMocks());

describe('archived assessments: students', () => {
  beforeEach(() => asRole('student'));

  it('are not in the coding list, even for a preview user', async () => {
    const res = await milestonesGet(event({ path: '/milestones', userId: 'student' }), {});
    expect(milestoneIds(res)).toEqual(['new']);
  });

  it('give a 404 on a direct link, even for a preview user', async () => {
    for (const id of ['old', 'old-hidden']) {
      const res = await milestonesGet(event({ path: `/milestones/${id}`, pathParameters: { milestoneId: id }, userId: 'student' }), {});
      expect(res.statusCode).toBe(404);
    }
  });

  it('cannot ask for them with includeArchived', async () => {
    const res = await milestonesGet(event({ path: '/milestones', query: { includeArchived: '1' }, userId: 'student' }), {});
    expect(milestoneIds(res)).toEqual(['new']);
  });

  it('are not in the embedded list and give a 404 on a direct link', async () => {
    const list = await embeddedGet(event({ path: '/embedded-assessments', query: { includeArchived: '1' }, userId: 'student' }), {});
    expect(JSON.parse(list.body).assessments.map((a) => a.milestoneId)).toEqual(['e-new']);
    const one = await embeddedGet(event({ path: '/embedded-assessments/e-old', pathParameters: { assessmentId: 'e-old' }, userId: 'student' }), {});
    expect(one.statusCode).toBe(404);
    const current = await embeddedGet(event({ path: '/embedded-assessments/e-new', pathParameters: { assessmentId: 'e-new' }, userId: 'student' }), {});
    expect(current.statusCode).toBe(200);
  });

  it('canSeeProblem is false for an archived assessment unless the viewer is an admin', () => {
    expect(canSeeProblem({ archived: true }, 'u', { isAdmin: false, ok: true })).toBe(false);
    expect(canSeeProblem({ archived: true, isHidden: true, previewUserIds: ['u'] }, 'u', { isAdmin: false, ok: true })).toBe(false);
    expect(canSeeProblem({ archived: true }, 'u', { isAdmin: false, ok: false })).toBe(false);
    expect(canSeeProblem({ archived: true }, 'u', { isAdmin: true, ok: true })).toBe(true);
    expect(canSeeProblem({ archived: false }, 'u', { isAdmin: false, ok: true })).toBe(true);
  });
});

describe('archived assessments: admins', () => {
  beforeEach(() => asRole('admin'));

  it('are left out of the lists by default and listed with the Show archived toggle', async () => {
    expect(milestoneIds(await milestonesGet(event({ path: '/milestones', userId: 'admin' }), {}))).toEqual(['new', 'hidden']);
    const withArchived = await milestonesGet(event({ path: '/milestones', query: { includeArchived: '1' }, userId: 'admin' }), {});
    expect(milestoneIds(withArchived)).toEqual(['old', 'old-hidden', 'new', 'hidden']);
    expect(JSON.parse(withArchived.body).milestones.find((m) => m.milestoneId === 'old').archived).toBe(true);
  });

  it('embedded: left out by default, listed with the toggle, a direct link still works', async () => {
    const plain = await embeddedGet(event({ path: '/embedded-assessments', userId: 'admin' }), {});
    expect(JSON.parse(plain.body).assessments.map((a) => a.milestoneId)).toEqual(['e-new']);
    const all = await embeddedGet(event({ path: '/embedded-assessments', query: { includeArchived: '1' }, userId: 'admin' }), {});
    expect(JSON.parse(all.body).assessments.map((a) => a.milestoneId)).toEqual(['e-old', 'e-new']);
    const one = await embeddedGet(event({ path: '/embedded-assessments/e-old', pathParameters: { assessmentId: 'e-old' }, userId: 'admin' }), {});
    expect(one.statusCode).toBe(200);
  });

  it('pending reviews of an archived assessment are left out by default and listed with the toggle', async () => {
    mockGetPending.mockResolvedValue([
      { submissionId: 's1', milestoneId: 'old', userId: 'u1' },
      { submissionId: 's2', milestoneId: 'new', userId: 'u2' },
    ]);
    const plain = JSON.parse((await pendingReviews(event({ path: '/credentials/get-pending-reviews', query: { filter: 'all' }, userId: 'admin' }), {})).body);
    expect(plain.submissions.map((s) => s.submissionId)).toEqual(['s2']);
    expect(plain.count).toBe(1);
    const all = JSON.parse((await pendingReviews(event({ path: '/credentials/get-pending-reviews', query: { includeArchived: '1' }, userId: 'admin' }), {})).body);
    expect(all.submissions.map((s) => [s.submissionId, s.milestoneArchived])).toEqual([['s1', true], ['s2', false]]);
  });
});

describe('credentials of an archived assessment', () => {
  it('a student still sees their own credentials', async () => {
    asRole('student');
    mockGetCredentialsByUser.mockResolvedValue([{ credentialId: 'c1', userId: 'student', milestoneId: 'old' }]);
    const res = await userCredentials(event({ path: '/credentials', userId: 'student' }), {});
    expect(JSON.parse(res.body).credentials.map((c) => c.credentialId)).toEqual(['c1']);
    expect(mockGetAllMilestones).not.toHaveBeenCalled();
  });
});

describe('archive-assessments script', () => {
  const milestones = [
    { milestoneId: 'a', title: 'A', archived: true },
    { milestoneId: 'b', title: 'B' },
    { milestoneId: 'c', title: 'C', isHidden: true },
  ];

  it('plans only the changes that differ', () => {
    expect(plannedChanges(milestones, { archive: ['a', 'b'] })).toEqual([{ milestoneId: 'b', title: 'B', archived: true }]);
    expect(plannedChanges(milestones, { unarchive: ['a'] })).toEqual([{ milestoneId: 'a', title: 'A', archived: false }]);
    expect(plannedChanges(milestones, { except: ['b'] })).toEqual([{ milestoneId: 'c', title: 'C', archived: true }]);
  });

  it('refuses an unknown id, so a typo cannot archive everything', () => {
    expect(() => plannedChanges(milestones, { except: ['typo'] })).toThrow('No assessment with id typo');
    expect(() => plannedChanges(milestones, { archive: ['typo'] })).toThrow('No assessment');
  });

  it('parses the options and refuses an empty call', () => {
    expect(() => parseArgs([])).toThrow('Nothing to do');
    expect(parseArgs(['--archive-all-except', 'b', '--yes'])).toMatchObject({ except: ['b'], yes: true });
    expect(() => parseArgs(['--archive'])).toThrow('needs a value');
  });

  it('a dry run prints the changes and writes nothing', async () => {
    const update = jest.fn();
    const lines = [];
    const changes = await execute(parseArgs(['--archive-all-except', 'b']), { milestones, update, print: (l) => lines.push(l) });
    expect(changes).toHaveLength(1);
    expect(update).not.toHaveBeenCalled();
    expect(lines.join('\n')).toContain('DRY RUN');
  });

  it('with --yes it writes only the archived flag', async () => {
    const update = jest.fn().mockResolvedValue({});
    await execute(parseArgs(['--archive-all-except', 'b', '--yes']), { milestones, update, print: () => {} });
    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith('c', { archived: true });
  });

  it('--list prints id, title, archived, hidden and the submission count, and writes nothing', async () => {
    const update = jest.fn();
    const lines = [];
    await execute(parseArgs(['--list']), { milestones, counts: { b: 3 }, update, print: (l) => lines.push(l) });
    expect(lines[0]).toBe('id\ttitle\tarchived\thidden\tsubmissions');
    expect(lines).toContain('b\tB\tfalse\tfalse\t3');
    expect(lines).toContain('a\tA\ttrue\tfalse\t0');
    expect(update).not.toHaveBeenCalled();
  });
});

// The student side of the interview-only flow: visibility, the GitHub username lookup (any case), linking the record, one interview per student,
// an interview that is not finished is flagged abandoned when the student comes back or when its time runs out, and the admin list.
jest.mock('../db/interviews', () => require('./helpers/a2-memory').makeMemoryInterviews());
jest.mock('../db/submissions');
jest.mock('../db/milestones');
jest.mock('../db/users');
jest.mock('../a2/imported-store', () => ({ ...jest.requireActual('../a2/imported-store'), findByUsername: jest.fn(), findClaimedBy: jest.fn(), claimRecord: jest.fn(), getRecord: jest.fn(), getCode: jest.fn() }));
jest.mock('../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));

const interviews = require('../db/interviews');
const { getMilestone } = require('../db/milestones');
const { getUser } = require('../db/users');
const importedStore = require('../a2/imported-store');
const student = require('../services/a2-student');
const config = require('../services/a2-student-config');
const { handler } = require('../../../functions/a2/student/index.js');
const { handler: issuesHandler } = require('../../../functions/a2/admin-issues/index.js');
const { IMPORT_ID, CODE, formAPlan, okRecord, MILESTONE } = require('./helpers/a2-fixture');

const NOW = Date.parse('2026-02-01T10:00:00Z');
const U1 = 'student-1';
const M = MILESTONE.milestoneId;
const invokePrepare = async () => {};

beforeEach(() => {
  interviews.reset();
  jest.clearAllMocks();
  getMilestone.mockResolvedValue({ ...MILESTONE });
  getUser.mockResolvedValue({ userId: U1, role: 'student', name: 'Sam', email: 's@example.com' });
  importedStore.findClaimedBy.mockResolvedValue(null);
  importedStore.findByUsername.mockResolvedValue({ importId: IMPORT_ID, status: 'ok', hasPlan: true });
  importedStore.getRecord.mockResolvedValue(okRecord(formAPlan()));
  importedStore.getCode.mockResolvedValue({ code: CODE, header: null });
});

const linked = () => importedStore.findClaimedBy.mockResolvedValue(IMPORT_ID);

describe('who can see the assessment', () => {
  it('hidden: only an admin or a user on the preview list; live: everyone', async () => {
    getMilestone.mockResolvedValue({ ...MILESTONE, isHidden: true, previewUserIds: ['other'] });
    await expect(student.getState({ userId: U1, milestoneId: M })).rejects.toMatchObject({ statusCode: 404 });
    getMilestone.mockResolvedValue({ ...MILESTONE, isHidden: true, previewUserIds: [U1] });
    await expect(student.getState({ userId: U1, milestoneId: M })).resolves.toMatchObject({ claimed: false, interview: null });
    getMilestone.mockResolvedValue({ ...MILESTONE, isHidden: true, previewUserIds: [] });
    getUser.mockResolvedValue({ userId: 'a', role: 'admin' });
    await expect(student.getState({ userId: 'a', milestoneId: M })).resolves.toBeDefined();
    getMilestone.mockResolvedValue({ ...MILESTONE, isHidden: false });
    getUser.mockResolvedValue({ userId: U1, role: 'student' });
    await expect(student.getState({ userId: U1, milestoneId: M })).resolves.toBeDefined();
  });

  it('an archived assessment is a 404 even for a preview user', async () => {
    getMilestone.mockResolvedValue({ ...MILESTONE, archived: true, isHidden: true, previewUserIds: [U1] });
    await expect(student.getState({ userId: U1, milestoneId: M })).rejects.toMatchObject({ statusCode: 404 });
  });

  it('refuses every action on a hidden assessment, not only the state', async () => {
    getMilestone.mockResolvedValue({ ...MILESTONE, isHidden: true, previewUserIds: [] });
    const calls = [
      () => student.lookup({ userId: U1, milestoneId: M, username: 'x' }),
      () => student.claim({ userId: U1, milestoneId: M, importId: IMPORT_ID }),
      () => student.start({ userId: U1, milestoneId: M, invokePrepare }),
    ];
    for (const call of calls) await expect(call()).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe('the username lookup', () => {
  it('matches a username in any case, with spaces around it (the index holds it lowercase)', async () => {
    const real = jest.requireActual('../a2/imported-store');
    const send = jest.fn(async () => ({ Items: [{ importId: IMPORT_ID, status: 'ok', plan: { version: 5 } }] }));
    const ddb = { client: { send }, QueryCommand: function QueryCommand(input) { this.input = input; } };
    const found = await real.findByUsername('  Alice-Dev ', { ddb });
    expect(send.mock.calls[0][0].input).toMatchObject({ IndexName: 'GithubUsernameIndex', ExpressionAttributeValues: { ':u': 'alice-dev' } });
    expect(found).toMatchObject({ importId: IMPORT_ID, hasPlan: true });
  });

  it('found: gives the code and the importId', async () => {
    await expect(student.lookup({ userId: U1, milestoneId: M, username: 'Someone', now: NOW })).resolves.toEqual({ found: true, importId: IMPORT_ID, code: CODE, codeVersion: null });
    expect(importedStore.findByUsername).toHaveBeenCalledWith('Someone');
    expect(interviews.misses).toHaveLength(0);
  });

  it('found: says which version of the code it is (short commit hash and the commit date), from the import record only', async () => {
    importedStore.findByUsername.mockResolvedValue({ importId: IMPORT_ID, status: 'ok', hasPlan: true, commitHash: 'a1b2c3d4e5f60718', commitDate: '2026-01-30T20:15:00Z' });
    const out = await student.lookup({ userId: U1, milestoneId: M, username: 'Someone', now: NOW });
    expect(out.codeVersion).toEqual({ hash: 'a1b2c3d', date: '2026-01-30T20:15:00Z' });
  });

  it('answers only found (that one record) or not found: no list of usernames, no other record fields', async () => {
    const found = await student.lookup({ userId: U1, milestoneId: M, username: 'Someone', now: NOW });
    expect(Object.keys(found).sort()).toEqual(['code', 'codeVersion', 'found', 'importId']);
    importedStore.findByUsername.mockResolvedValue(null);
    const missing = await student.lookup({ userId: U1, milestoneId: M, username: 'Nobody', now: NOW });
    expect(Object.keys(missing).sort()).toEqual(['found', 'message']);
  });

  it('not found: the deadline message with the one config value, and the miss is kept for the admin list', async () => {
    importedStore.findByUsername.mockResolvedValue(null);
    const out = await student.lookup({ userId: U1, milestoneId: M, username: ' Typo-User ', now: NOW });
    expect(out.found).toBe(false);
    expect(out.message).toBe(`No submission was found for this GitHub username before the deadline (${config.SUBMISSION_DEADLINE}). Check the spelling, or contact your instructor.`);
    expect(out.message).toBe('No submission was found for this GitHub username before the deadline (September 17, 2026, 11:59 PM). Check the spelling, or contact your instructor.');
    expect(interviews.misses).toEqual([expect.objectContaining({ userId: U1, username: 'typo-user', reason: 'not_found' })]);
  });

  it('a record without an interview plan counts as not found', async () => {
    importedStore.findByUsername.mockResolvedValue({ importId: IMPORT_ID, status: 'no_version_before_deadline', hasPlan: false });
    expect((await student.lookup({ userId: U1, milestoneId: M, username: 'x', now: NOW })).found).toBe(false);
    expect(interviews.misses[0].reason).toBe('no_interview_plan');
  });

  it('rejects an empty username, and a student who already linked a record', async () => {
    await expect(student.lookup({ userId: U1, milestoneId: M, username: '   ' })).rejects.toMatchObject({ statusCode: 400 });
    linked();
    await expect(student.lookup({ userId: U1, milestoneId: M, username: 'x' })).rejects.toMatchObject({ statusCode: 409 });
  });
});

describe('linking the record', () => {
  it('stores the account on the record', async () => {
    await expect(student.claim({ userId: U1, milestoneId: M, importId: IMPORT_ID, now: NOW })).resolves.toEqual({ claimed: true });
    expect(importedStore.claimRecord).toHaveBeenCalledWith(IMPORT_ID, U1, NOW);
  });

  it('a second link from the same account is refused; another account may link the same record (no check)', async () => {
    linked();
    await expect(student.claim({ userId: U1, milestoneId: M, importId: IMPORT_ID })).rejects.toMatchObject({ statusCode: 409 });
    importedStore.findClaimedBy.mockResolvedValue(null);
    await expect(student.claim({ userId: 'student-2', milestoneId: M, importId: IMPORT_ID })).resolves.toEqual({ claimed: true });
  });

  it('a record without a plan cannot be linked', async () => {
    importedStore.getRecord.mockResolvedValue({ importId: IMPORT_ID, plan: { noPlan: 'x' } });
    await expect(student.claim({ userId: U1, milestoneId: M, importId: IMPORT_ID })).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe('one interview per student', () => {
  it('needs a linked record', async () => {
    await expect(student.start({ userId: U1, milestoneId: M, now: NOW, invokePrepare })).rejects.toMatchObject({ statusCode: 409 });
  });

  it('creates the interview from the linked record like a practice one, with a session key and the clock still stopped', async () => {
    linked();
    const out = await student.start({ userId: U1, milestoneId: M, now: NOW, invokePrepare });
    expect(out.interviewId).toBe(`inta_${U1}`);
    expect(out.sessionKey).toMatch(/^[0-9a-f]{48}$/);
    const meta = interviews.store.get(out.interviewId).meta;
    expect(meta).toMatchObject({ userId: U1, importId: IMPORT_ID, interviewOnly: true, isPractice: false, status: 'in_progress', deadline: null, promptVersion: 'host.a2' });
    expect(meta.sessionKeyHash).toBeTruthy();
    expect(meta.codeVersion).toBeNull();
    expect(JSON.stringify(meta)).not.toContain(out.sessionKey);
  });

  it('keeps the version of the code on the interview and shows it in the student view', async () => {
    linked();
    importedStore.getRecord.mockResolvedValue({ ...okRecord(formAPlan()), commitHash: 'ffeeddccbbaa9988', commitDate: '2026-01-30T20:15:00Z' });
    const out = await student.start({ userId: U1, milestoneId: M, now: NOW, invokePrepare });
    const meta = interviews.store.get(out.interviewId).meta;
    expect(meta.codeVersion).toEqual({ hash: 'ffeeddc', date: '2026-01-30T20:15:00Z' });
    const { toStudentInterview } = require('../utils/interview-view');
    expect(toStudentInterview(meta, [], { now: NOW, code: CODE }).codeVersion).toEqual({ hash: 'ffeeddc', date: '2026-01-30T20:15:00Z' });
  });

  it('a second start never creates another one', async () => {
    linked();
    await student.start({ userId: U1, milestoneId: M, now: NOW, invokePrepare });
    await expect(student.start({ userId: U1, milestoneId: M, now: NOW + 1000, invokePrepare })).rejects.toMatchObject({ statusCode: 409 });
    expect([...interviews.store.keys()]).toEqual([`inta_${U1}`]);
  });
});

describe('an interview that is not finished', () => {
  async function startedWithOneAnswer() {
    linked();
    const out = await student.start({ userId: U1, milestoneId: M, now: NOW, invokePrepare });
    const stored = interviews.store.get(out.interviewId).meta;
    stored.deadline = new Date(NOW + 20 * 60000).toISOString();
    stored.startedAt = new Date(NOW).toISOString();
    stored.a2Log[0].path[0].studentAnswer = '[3, 5, 8]';
    return out.interviewId;
  }

  it('is not continued when the student comes back: finished as abandoned, answers kept, with the flag, the time and the last step', async () => {
    const id = await startedWithOneAnswer();
    const state = await student.getState({ userId: U1, milestoneId: M, now: NOW + 5 * 60000 });
    expect(state).toMatchObject({ claimed: true, justAbandoned: true, interview: { interviewId: id, status: 'abandoned', abandoned: true } });
    const meta = interviews.store.get(id).meta;
    expect(meta).toMatchObject({ status: 'abandoned', abandoned: true, abandonedAt: new Date(NOW + 5 * 60000).toISOString() });
    expect(meta.lastAnsweredStep).toMatchObject({ question: 1, step: 'main' });
    expect(meta.a2Log[0].path[0].studentAnswer).toBe('[3, 5, 8]');
    const again = await student.getState({ userId: U1, milestoneId: M, now: NOW + 9 * 60000 });
    expect(again).toMatchObject({ justAbandoned: false, interview: { status: 'abandoned' } });
    await expect(student.start({ userId: U1, milestoneId: M, now: NOW + 9 * 60000, invokePrepare })).rejects.toMatchObject({ statusCode: 409 });
  });

  it('a finished interview is left as it is', async () => {
    const id = await startedWithOneAnswer();
    Object.assign(interviews.store.get(id).meta, { status: 'completed' });
    expect(await student.getState({ userId: U1, milestoneId: M, now: NOW + 5 * 60000 })).toMatchObject({ justAbandoned: false, interview: { status: 'completed', abandoned: false } });
    expect(interviews.store.get(id).meta).not.toHaveProperty('abandoned');
  });

  it('is flagged abandoned by the sweep once its time limit passed, even if the student never returns', async () => {
    const id = await startedWithOneAnswer();
    expect(await student.sweep({ now: NOW + 20 * 60000 + 60000 })).toEqual({ flagged: 0 });
    expect(await student.sweep({ now: NOW + 20 * 60000 + config.SWEEP_GRACE_MS + 1000 })).toEqual({ flagged: 1 });
    expect(interviews.store.get(id).meta).toMatchObject({ status: 'abandoned', abandoned: true, endReason: 'deadline_passed', lastAnsweredStep: expect.objectContaining({ step: 'main' }) });
    expect(await student.sweep({ now: NOW + 99 * 60000 })).toEqual({ flagged: 0 });
  });

  it('the sweep leaves practice interviews alone and catches a clock that never started', async () => {
    const id = await startedWithOneAnswer();
    interviews.store.get(id).meta.deadline = null;
    interviews.store.set('intp_x', { meta: { interviewId: 'intp_x', interviewOnly: true, isPractice: true, status: 'in_progress', deadline: new Date(NOW).toISOString(), startedAt: new Date(NOW).toISOString() }, turns: [] });
    expect(await student.sweep({ now: NOW + 25 * 60000 })).toEqual({ flagged: 0 });
    expect(await student.sweep({ now: NOW + 34 * 60000 })).toEqual({ flagged: 1 });
    expect(interviews.store.get('intp_x').meta.status).toBe('in_progress');
  });
});

describe('the admin list', () => {
  it('has a row for each not-found username and each interview with a problem, and none for clean ones', async () => {
    linked();
    const id = (await student.start({ userId: U1, milestoneId: M, now: NOW, invokePrepare })).interviewId;
    importedStore.findByUsername.mockResolvedValue(null);
    importedStore.findClaimedBy.mockResolvedValue(null);
    await student.lookup({ userId: 'student-9', milestoneId: M, username: 'Nobody', now: NOW + 1000 });
    const meta = interviews.store.get(id).meta;
    Object.assign(meta, { status: 'abandoned', abandoned: true, abandonedAt: new Date(NOW + 60000).toISOString(), lastAnsweredStep: { question: 2, function: 'splitString', step: 'followUp1', type: 'tracing' }, recording: { status: 'failed', errorMessage: 'network' } });
    meta.a2Log[1].path = [{ step: 'main', systemError: true, studentAnswer: 'x' }];
    interviews.store.set('inta_clean', { meta: { interviewId: 'inta_clean', userId: 'c', interviewOnly: true, isPractice: false, status: 'completed', startedAt: new Date(NOW).toISOString(), recording: { status: 'uploaded' }, a2Log: [] }, turns: [] });

    const { rows } = await student.listIssues();
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.kind === 'not_found')).toMatchObject({ userId: 'student-9', username: 'nobody', interviewId: null, issues: ['Username not found'] });
    const row = rows.find((r) => r.interviewId === id);
    expect(row.user).toBe('Sam (s@example.com)');
    expect(row.issues).toEqual(['Abandoned: last answered splitString, followUp1', 'Recording failed: network', expect.stringContaining('system error')]);
  });

  it('leaves out rows of an archived assessment unless asked, and says which rows are archived', async () => {
    importedStore.findByUsername.mockResolvedValue(null);
    await student.lookup({ userId: 'student-9', milestoneId: M, username: 'Nobody', now: NOW });
    expect((await student.listIssues()).rows).toHaveLength(1);
    getMilestone.mockResolvedValue({ ...MILESTONE, archived: true });
    expect((await student.listIssues()).rows).toHaveLength(0);
    const all = await student.listIssues({ includeArchived: true });
    expect(all.rows).toHaveLength(1);
    expect(all.rows[0].archived).toBe(true);
  });

  it('flags a finished interview whose recording never arrived, but not one still running', async () => {
    const mk = (interviewId, status, recording) => interviews.store.set(interviewId, { meta: { interviewId, userId: 'u', interviewOnly: true, isPractice: false, status, startedAt: new Date(NOW).toISOString(), ...(recording && { recording }), a2Log: [] }, turns: [] });
    mk('inta_a', 'completed', { status: 'started' });
    mk('inta_b', 'completed', null);
    mk('inta_c', 'timed_out', { status: 'partial' });
    mk('inta_d', 'in_progress', { status: 'started' });
    const { rows } = await student.listIssues();
    expect(Object.fromEntries(rows.map((r) => [r.interviewId, r.issues[0]]))).toEqual({
      inta_a: 'Recording missing', inta_b: 'Recording missing', inta_c: 'Recording partial (one file)',
    });
  });

  it('is admin only', async () => {
    getUser.mockResolvedValue({ userId: U1, role: 'student' });
    const res = await issuesHandler({ httpMethod: 'GET', requestContext: { authorizer: { claims: { sub: U1 } } }, headers: {} });
    expect(res.statusCode).toBe(403);
  });
});

describe('a student opening their interview (the page polls GET /interviews/{id}?peek=1)', () => {
  const accessDenied = Object.assign(new Error('not authorized to perform: dynamodb:GetItem on table/Milestones'), { name: 'AccessDeniedException' });
  const { getInterview } = require('../services/interview-service');

  it('still gets the interview when the assessment cannot be read (the archived check never breaks the page)', async () => {
    linked();
    const { interviewId } = await student.start({ userId: U1, milestoneId: M, now: NOW, invokePrepare });
    getMilestone.mockRejectedValue(accessDenied);
    const { interview } = await getInterview({ userId: U1, interviewId, isAdmin: false, peek: true, now: NOW + 1000 });
    expect(interview).toMatchObject({ interviewId, status: 'in_progress' });
  });

  it('is a 404 when the assessment is archived, and an admin is never asked', async () => {
    linked();
    const { interviewId } = await student.start({ userId: U1, milestoneId: M, now: NOW, invokePrepare });
    getMilestone.mockResolvedValue({ ...MILESTONE, archived: true });
    await expect(getInterview({ userId: U1, interviewId, isAdmin: false, peek: true, now: NOW + 1000 })).rejects.toMatchObject({ statusCode: 404 });
    getMilestone.mockClear();
    await expect(getInterview({ userId: 'admin', interviewId, isAdmin: true, now: NOW + 1000 })).resolves.toBeDefined();
    expect(getMilestone).not.toHaveBeenCalled();
  });
});

describe('the handler', () => {
  const event = (httpMethod, path, body, query) => ({ httpMethod, path, body: body && JSON.stringify(body), queryStringParameters: query, requestContext: { authorizer: { claims: { sub: U1 } } }, headers: {} });

  it('routes state, lookup, claim and start', async () => {
    expect(JSON.parse((await handler(event('GET', '/a2/student', null, { milestoneId: M }))).body)).toMatchObject({ claimed: false });
    expect(JSON.parse((await handler(event('POST', '/a2/student/lookup', { milestoneId: M, username: 'x' }))).body)).toMatchObject({ found: true });
    expect(JSON.parse((await handler(event('POST', '/a2/student/claim', { milestoneId: M, importId: IMPORT_ID }))).body)).toEqual({ claimed: true });
    linked();
    const started = await handler(event('POST', '/a2/student/start', { milestoneId: M }));
    expect(started.statusCode).toBe(201);
  });
});

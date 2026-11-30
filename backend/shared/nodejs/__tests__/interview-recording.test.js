// The recording status of an interview: only the owner may set it, keys must be this interview's own, and only admins get playback URLs.
jest.mock('../db/interviews', () => ({
  getInterviewMeta: jest.fn(),
  saveRecording: jest.fn(async (id, rec) => rec),
}));
jest.mock('../db/users');
jest.mock('../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));
jest.mock('@aws-sdk/client-s3', () => ({ S3Client: jest.fn(), GetObjectCommand: jest.fn((input) => ({ input })) }), { virtual: true });
jest.mock('@aws-sdk/s3-request-presigner', () => ({ getSignedUrl: jest.fn(async (_c, cmd) => `https://signed.example/${cmd.input.Key}`) }), { virtual: true });

const interviews = require('../db/interviews');
const { getUser } = require('../db/users');
const { handler: saveHandler } = require('../../../functions/interviews/recording/index.js');
const { handler: urlsHandler } = require('../../../functions/interviews/recording-urls/index.js');

const ID = 'intp_abc';
const webcamKey = `recordings/u1/${ID}/webcam.webm`;
const screenKey = `recordings/u1/${ID}/screen.webm`;

const meta = (over = {}) => ({ interviewId: ID, sk: 'META', userId: 'u1', status: 'in_progress', ...over });
const claims = (userId) => ({ authorizer: { claims: { sub: userId } } });
const saveEvent = (userId, body, id = ID) => ({
  httpMethod: 'POST', pathParameters: { interviewId: id }, body: JSON.stringify(body), requestContext: claims(userId), headers: {},
});
const urlsEvent = (userId, id = ID) => ({ httpMethod: 'GET', pathParameters: { interviewId: id }, requestContext: claims(userId), headers: {} });
const parse = (res) => JSON.parse(res.body);

beforeEach(() => {
  jest.clearAllMocks();
  interviews.getInterviewMeta.mockResolvedValue(meta());
});

describe('POST /interviews/{id}/recording', () => {
  it('stores started for the owner', async () => {
    const res = await saveHandler(saveEvent('u1', { status: 'started', startedAt: '2026-01-01T10:00:00Z' }));
    expect(res.statusCode).toBe(200);
    expect(interviews.saveRecording).toHaveBeenCalledWith(ID, expect.objectContaining({ status: 'started', startedAt: '2026-01-01T10:00:00.000Z' }));
  });

  it('refuses everyone but the owner, admins included, and writes nothing', async () => {
    getUser.mockResolvedValue({ userId: 'admin1', role: 'admin' });
    const res = await saveHandler(saveEvent('admin1', { status: 'started' }));
    expect(res.statusCode).toBe(403);
    expect(interviews.saveRecording).not.toHaveBeenCalled();
  });

  it('404 for an unknown interview', async () => {
    interviews.getInterviewMeta.mockResolvedValue(null);
    expect((await saveHandler(saveEvent('u1', { status: 'started' }))).statusCode).toBe(404);
  });

  it('accepts uploaded with both keys, sizes and times, keeping the start time from started', async () => {
    interviews.getInterviewMeta.mockResolvedValue(meta({ recording: { status: 'started', startedAt: '2026-01-01T10:00:00.000Z' } }));
    const res = await saveHandler(saveEvent('u1', { status: 'uploaded', webcamKey, screenKey, webcamBytes: 1000, screenBytes: 2000, endedAt: '2026-01-01T10:20:00Z' }));
    expect(res.statusCode).toBe(200);
    expect(interviews.saveRecording).toHaveBeenCalledWith(ID, expect.objectContaining({
      status: 'uploaded', webcamKey, screenKey, webcamBytes: 1000, screenBytes: 2000, startedAt: '2026-01-01T10:00:00.000Z', endedAt: '2026-01-01T10:20:00.000Z',
    }));
  });

  it('partial needs exactly one key, uploaded needs both, started none', async () => {
    expect((await saveHandler(saveEvent('u1', { status: 'partial', webcamKey, screenKey }))).statusCode).toBe(400);
    expect((await saveHandler(saveEvent('u1', { status: 'partial' }))).statusCode).toBe(400);
    expect((await saveHandler(saveEvent('u1', { status: 'uploaded', webcamKey }))).statusCode).toBe(400);
    expect((await saveHandler(saveEvent('u1', { status: 'started', webcamKey }))).statusCode).toBe(400);
    expect((await saveHandler(saveEvent('u1', { status: 'partial', screenKey }))).statusCode).toBe(200);
  });

  it('failed stores a shortened error message', async () => {
    const res = await saveHandler(saveEvent('u1', { status: 'failed', errorMessage: 'x'.repeat(1000) }));
    expect(res.statusCode).toBe(200);
    expect(interviews.saveRecording.mock.calls[0][1].errorMessage).toHaveLength(300);
  });

  it('rejects an unknown status', async () => {
    expect((await saveHandler(saveEvent('u1', { status: 'done' }))).statusCode).toBe(400);
    expect((await saveHandler(saveEvent('u1', {}))).statusCode).toBe(400);
  });

  it('rejects a key that is not this interview\'s own', async () => {
    const other = await saveHandler(saveEvent('u1', { status: 'partial', webcamKey: 'recordings/u2/intp_abc/webcam.webm' }));
    const swapped = await saveHandler(saveEvent('u1', { status: 'partial', webcamKey: screenKey }));
    expect([other.statusCode, swapped.statusCode]).toEqual([400, 400]);
    expect(interviews.saveRecording).not.toHaveBeenCalled();
  });

  it('rejects bad sizes and dates', async () => {
    expect((await saveHandler(saveEvent('u1', { status: 'failed', webcamBytes: -1 }))).statusCode).toBe(400);
    expect((await saveHandler(saveEvent('u1', { status: 'failed', endedAt: 'never' }))).statusCode).toBe(400);
  });

  it('started never overwrites a stored result', async () => {
    const stored = { status: 'uploaded', webcamKey, screenKey };
    interviews.getInterviewMeta.mockResolvedValue(meta({ recording: stored }));
    const res = await saveHandler(saveEvent('u1', { status: 'started' }));
    expect(res.statusCode).toBe(200);
    expect(parse(res).recording).toEqual(stored);
    expect(interviews.saveRecording).not.toHaveBeenCalled();
  });
});

describe('GET /interviews/{id}/recording-urls', () => {
  it('is admin only', async () => {
    getUser.mockResolvedValue({ userId: 'u1', role: 'student' });
    const res = await urlsHandler(urlsEvent('u1'));
    expect(res.statusCode).toBe(403);
    expect(interviews.getInterviewMeta).not.toHaveBeenCalled();
  });

  it('gives a link for each stored file to an admin', async () => {
    getUser.mockResolvedValue({ userId: 'admin1', role: 'admin' });
    interviews.getInterviewMeta.mockResolvedValue(meta({ recording: { status: 'uploaded', webcamKey, screenKey } }));
    const body = parse(await urlsHandler(urlsEvent('admin1')));
    expect(body.urls).toEqual({ webcam: `https://signed.example/${webcamKey}`, screen: `https://signed.example/${screenKey}` });
    expect(body.recording.status).toBe('uploaded');
  });

  it('gives only the stored file for a partial recording, and nothing when none was stored', async () => {
    getUser.mockResolvedValue({ userId: 'admin1', role: 'admin' });
    interviews.getInterviewMeta.mockResolvedValue(meta({ recording: { status: 'partial', screenKey } }));
    expect(Object.keys(parse(await urlsHandler(urlsEvent('admin1'))).urls)).toEqual(['screen']);
    interviews.getInterviewMeta.mockResolvedValue(meta());
    const none = parse(await urlsHandler(urlsEvent('admin1')));
    expect(none.urls).toEqual({});
    expect(none.recording).toBeNull();
  });

  it('never signs a key outside the interview\'s own folder', async () => {
    getUser.mockResolvedValue({ userId: 'admin1', role: 'admin' });
    interviews.getInterviewMeta.mockResolvedValue(meta({ recording: { status: 'partial', webcamKey: 'a2-pilot/secret.webm' } }));
    expect(parse(await urlsHandler(urlsEvent('admin1'))).urls).toEqual({});
  });

  it('404 for an unknown interview', async () => {
    getUser.mockResolvedValue({ userId: 'admin1', role: 'admin' });
    interviews.getInterviewMeta.mockResolvedValue(null);
    expect((await urlsHandler(urlsEvent('admin1'))).statusCode).toBe(404);
  });
});

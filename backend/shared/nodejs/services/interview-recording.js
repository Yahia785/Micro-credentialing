/**
 * The webcam and screen recording of an interview session: its status is stored on the interview record.
 * Only IDs, keys, sizes and times are stored; a recording problem never changes the interview itself.
 */
const interviews = require('../db/interviews');
const { ValidationError, NotFoundError, ForbiddenError } = require('../utils/errors');

const RECORDING_STATUS = Object.freeze({ STARTED: 'started', UPLOADED: 'uploaded', PARTIAL: 'partial', FAILED: 'failed' });
const STATUSES = Object.values(RECORDING_STATUS);
const MAX_ERROR_LENGTH = 300;
const MAX_BYTES = 5 * 1024 * 1024 * 1024;
const FILES = Object.freeze({ webcam: 'webcamKey', screen: 'screenKey' });

const keyFor = (userId, interviewId, fileType) => `recordings/${userId}/${interviewId}/${fileType}.webm`;

function cleanTime(value, name) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) throw new ValidationError(`${name} must be a date`);
  return new Date(value).toISOString();
}

function cleanSize(value, name) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > MAX_BYTES) throw new ValidationError(`${name} must be a number of bytes`);
  return Math.round(value);
}

/**
 * Owner only: set the recording status of the caller's own interview.
 * Body: { status, webcamKey?, screenKey?, webcamBytes?, screenBytes?, startedAt?, endedAt?, errorMessage? }.
 * A key must be exactly the key the upload URL endpoint gives for this user and interview. "uploaded" needs both keys,
 * "partial" exactly one. Once a result (uploaded, partial, failed) is stored, "started" cannot overwrite it.
 */
async function saveRecordingInfo({ userId, interviewId, body, now = Date.now() }) {
  if (!interviewId || typeof interviewId !== 'string') throw new ValidationError('interviewId is required');
  const input = body && typeof body === 'object' ? body : {};
  if (!STATUSES.includes(input.status)) throw new ValidationError(`status must be one of: ${STATUSES.join(', ')}`);

  const stored = await interviews.getInterviewMeta(interviewId);
  if (!stored) throw new NotFoundError('Interview');
  if (stored.userId !== userId) throw new ForbiddenError('You can only save the recording of your own interview');

  const recording = { status: input.status, updatedAt: new Date(now).toISOString() };
  for (const [fileType, field] of Object.entries(FILES)) {
    if (input[field] === undefined || input[field] === null || input[field] === '') continue;
    if (input[field] !== keyFor(userId, interviewId, fileType)) throw new ValidationError(`${field} is not the key of this interview's ${fileType} recording`);
    recording[field] = input[field];
  }
  const bytes = { webcamBytes: cleanSize(input.webcamBytes, 'webcamBytes'), screenBytes: cleanSize(input.screenBytes, 'screenBytes') };
  for (const [field, value] of Object.entries(bytes)) if (value !== null) recording[field] = value;
  const startedAt = cleanTime(input.startedAt, 'startedAt');
  const endedAt = cleanTime(input.endedAt, 'endedAt');
  if (startedAt) recording.startedAt = startedAt;
  if (endedAt) recording.endedAt = endedAt;

  const keyCount = Object.values(FILES).filter((field) => recording[field]).length;
  if (input.status === RECORDING_STATUS.UPLOADED && keyCount !== 2) throw new ValidationError('uploaded needs both webcamKey and screenKey');
  if (input.status === RECORDING_STATUS.PARTIAL && keyCount !== 1) throw new ValidationError('partial needs exactly one of webcamKey and screenKey');
  if (input.status === RECORDING_STATUS.STARTED && keyCount !== 0) throw new ValidationError('started cannot carry keys');
  if (input.status === RECORDING_STATUS.FAILED && input.errorMessage) {
    recording.errorMessage = String(input.errorMessage).slice(0, MAX_ERROR_LENGTH);
  }

  if (input.status === RECORDING_STATUS.STARTED) {
    const existing = stored.recording;
    if (existing && existing.status !== RECORDING_STATUS.STARTED) return { recording: existing };
    if (!recording.startedAt) recording.startedAt = recording.updatedAt;
  } else if (!recording.startedAt && stored.recording && stored.recording.startedAt) {
    recording.startedAt = stored.recording.startedAt;
  }

  await interviews.saveRecording(interviewId, recording);
  return { recording };
}

/**
 * Admin only (the handler enforces it): download links for the stored recording of one interview.
 * `presign(key)` gives a time-limited GET link. Only keys under this interview's own recording folder are ever signed.
 */
async function getRecordingUrls({ interviewId, presign }) {
  if (!interviewId || typeof interviewId !== 'string') throw new ValidationError('interviewId is required');
  const stored = await interviews.getInterviewMeta(interviewId);
  if (!stored) throw new NotFoundError('Interview');
  const recording = stored.recording || null;
  const urls = {};
  if (recording) {
    for (const [fileType, field] of Object.entries(FILES)) {
      if (recording[field] === keyFor(stored.userId, interviewId, fileType)) urls[fileType] = await presign(recording[field]);
    }
  }
  return { interviewId, recording, urls };
}

module.exports = { saveRecordingInfo, getRecordingUrls, RECORDING_STATUS, keyFor };

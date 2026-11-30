import { useCallback, useEffect, useRef, useState } from 'react';
import { saveInterviewRecording } from '../api/interviews';
import { uploadRecording } from '../api/proctoring';
import type { RecordingStatus } from '../types/interview';
import { stopStreams, type RecordingStreams } from '../utils/recordingHandoff';

// A 20-minute session stays small: webcam 640x480 at about 250 kbps (with audio), screen 5 fps at about 300 kbps.
const WEBCAM_VIDEO_BPS = 220000;
const WEBCAM_AUDIO_BPS = 32000;
const SCREEN_VIDEO_BPS = 300000;
const SLICE_MS = 1000;

export type FileKind = 'webcam' | 'screen';
export type FileState = 'recording' | 'uploading' | 'done' | 'failed' | 'none';
export type RecorderPhase = 'idle' | 'recording' | 'uploading' | 'finished';

export interface FileStatus {
  state: FileState;
  bytes: number;
}

const emptyFile = (): FileStatus => ({ state: 'none', bytes: 0 });

function pickMimeType() {
  if (MediaRecorder.isTypeSupported('video/webm;codecs=vp9')) return 'video/webm;codecs=vp9';
  if (MediaRecorder.isTypeSupported('video/webm;codecs=vp8')) return 'video/webm;codecs=vp8';
  return 'video/webm';
}

interface Track {
  recorder: MediaRecorder | null;
  chunks: Blob[];
  blob: Blob | null;
  key: string | null;
}

const newTrack = (): Track => ({ recorder: null, chunks: [], blob: null, key: null });

function startRecorder(stream: MediaStream, options: MediaRecorderOptions, track: Track) {
  const recorder = new MediaRecorder(stream, { mimeType: pickMimeType(), ...options });
  recorder.ondataavailable = (event) => {
    if (event.data && event.data.size > 0) track.chunks.push(event.data);
  };
  recorder.start(SLICE_MS);
  track.recorder = recorder;
}

function stopRecorder(track: Track): Promise<void> {
  return new Promise((resolve) => {
    const recorder = track.recorder;
    if (!recorder || recorder.state === 'inactive') {
      resolve();
      return;
    }
    recorder.onstop = () => resolve();
    try {
      recorder.stop();
    } catch {
      resolve();
    }
  });
}

const reasonOf = (error: unknown) => (error instanceof Error && error.message ? error.message : 'unknown error');

/**
 * Records the webcam (with microphone) and the screen of an interview session and uploads both when it ends.
 * Recording or upload problems never reach the interview: they only change `outcome`, and the status is stored on the interview.
 * Without streams nothing is recorded. `finish()` stops recording and uploads; `retry()` uploads again what failed.
 */
export function useInterviewRecorder(interviewId: string, streams: RecordingStreams | null) {
  const [phase, setPhase] = useState<RecorderPhase>('idle');
  const [files, setFiles] = useState<Record<FileKind, FileStatus>>({ webcam: emptyFile(), screen: emptyFile() });
  const [outcome, setOutcome] = useState<RecordingStatus | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const tracksRef = useRef<Record<FileKind, Track>>({ webcam: newTrack(), screen: newTrack() });
  const startedRef = useRef(false);
  const finishedRef = useRef(false);
  const startedAtRef = useRef<string | null>(null);
  const endedAtRef = useRef<string | null>(null);
  const streamsRef = useRef(streams);
  streamsRef.current = streams;
  const mountedRef = useRef(true);

  const setFile = useCallback((kind: FileKind, patch: Partial<FileStatus>) => {
    setFiles((current) => ({ ...current, [kind]: { ...current[kind], ...patch } }));
  }, []);

  const store = useCallback(
    (status: RecordingStatus, extra: { errorMessage?: string } = {}) => {
      const { webcam, screen } = tracksRef.current;
      return saveInterviewRecording(interviewId, {
        status,
        ...(webcam.key && { webcamKey: webcam.key, webcamBytes: webcam.blob?.size }),
        ...(screen.key && { screenKey: screen.key, screenBytes: screen.blob?.size }),
        ...(startedAtRef.current && { startedAt: startedAtRef.current }),
        ...(endedAtRef.current && { endedAt: endedAtRef.current }),
        ...extra,
      }).catch(() => undefined);
    },
    [interviewId],
  );

  // Start recording as soon as the streams are there. A recorder that cannot start is stored as failed; the interview goes on.
  useEffect(() => {
    if (!streams || !interviewId || startedRef.current) return;
    startedRef.current = true;
    void (async () => {
      const [webcamTrack] = streams.webcam.getVideoTracks();
      const [screenTrack] = streams.screen.getVideoTracks();
      await Promise.allSettled([
        webcamTrack?.applyConstraints({ width: { max: 640 }, height: { max: 480 }, frameRate: { max: 15 } }),
        screenTrack?.applyConstraints({ frameRate: { max: 5 } }),
      ]);
      try {
        startRecorder(streams.webcam, { videoBitsPerSecond: WEBCAM_VIDEO_BPS, audioBitsPerSecond: WEBCAM_AUDIO_BPS }, tracksRef.current.webcam);
        startRecorder(streams.screen, { videoBitsPerSecond: SCREEN_VIDEO_BPS }, tracksRef.current.screen);
      } catch (error) {
        stopStreams(streams);
        finishedRef.current = true;
        setFailure(`Recording could not start: ${reasonOf(error)}`);
        setOutcome('failed');
        setPhase('finished');
        void store('failed', { errorMessage: `Recording could not start: ${reasonOf(error)}` });
        return;
      }
      startedAtRef.current = new Date().toISOString();
      setFile('webcam', { state: 'recording' });
      setFile('screen', { state: 'recording' });
      setPhase('recording');
      void store('started');
    })();
  }, [streams, interviewId, store, setFile]);

  // Leaving the page without finishing (not a React re-mount) releases the camera and the screen. The recording is not uploaded: it stays "started".
  useEffect(() => {
    mountedRef.current = true;
    const tracks = tracksRef.current;
    return () => {
      mountedRef.current = false;
      window.setTimeout(() => {
        if (mountedRef.current || finishedRef.current) return;
        (['webcam', 'screen'] as FileKind[]).forEach((kind) => {
          if (tracks[kind].recorder?.state === 'recording') tracks[kind].recorder?.stop();
        });
        stopStreams(streamsRef.current);
      }, 0);
    };
  }, []);

  const upload = useCallback(async () => {
    setPhase('uploading');
    setFailure(null);
    const errors: string[] = [];
    await Promise.all(
      (['webcam', 'screen'] as FileKind[]).map(async (kind) => {
        const track = tracksRef.current[kind];
        if (track.key) return;
        if (!track.blob || track.blob.size === 0) {
          setFile(kind, { state: 'failed' });
          errors.push(`${kind}: nothing was recorded`);
          return;
        }
        setFile(kind, { state: 'uploading', bytes: track.blob.size });
        try {
          track.key = await uploadRecording(interviewId, kind, track.blob);
          setFile(kind, { state: 'done' });
        } catch (error) {
          setFile(kind, { state: 'failed' });
          errors.push(`${kind}: ${reasonOf(error)}`);
        }
      }),
    );
    const uploaded = (['webcam', 'screen'] as FileKind[]).filter((kind) => tracksRef.current[kind].key).length;
    const status: RecordingStatus = uploaded === 2 ? 'uploaded' : uploaded === 1 ? 'partial' : 'failed';
    const message = errors.join('; ');
    await store(status, status === 'uploaded' ? {} : { errorMessage: message });
    setFailure(status === 'uploaded' ? null : message);
    setOutcome(status);
    setPhase('finished');
  }, [interviewId, store, setFile]);

  const finish = useCallback(async () => {
    if (finishedRef.current || !startedRef.current || tracksRef.current.webcam.recorder === null) return;
    finishedRef.current = true;
    endedAtRef.current = new Date().toISOString();
    setPhase('uploading');
    await Promise.all([stopRecorder(tracksRef.current.webcam), stopRecorder(tracksRef.current.screen)]);
    stopStreams(streamsRef.current);
    (['webcam', 'screen'] as FileKind[]).forEach((kind) => {
      const track = tracksRef.current[kind];
      track.blob = track.chunks.length > 0 ? new Blob(track.chunks, { type: 'video/webm' }) : null;
      track.chunks = [];
    });
    await upload();
  }, [upload]);

  const retry = useCallback(() => {
    if (phase === 'finished' && outcome !== 'uploaded') void upload();
  }, [phase, outcome, upload]);

  return { phase, files, outcome, failure, finish, retry, recording: phase === 'recording' };
}

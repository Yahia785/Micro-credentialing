import { useEffect, useState } from 'react';
import { getInterviewRecordingUrls } from '../../api/interviews';
import type { InterviewRecording } from '../../types/interview';
import { formatDateTime } from '../../utils/interview';
import { Alert, Card, Spinner } from '../ui';
import styles from './InterviewRecordingCard.module.css';

interface InterviewRecordingCardProps {
  interviewId: string;
  recording: InterviewRecording | null | undefined;
}

const megabytes = (bytes?: number) => (bytes ? ` (${(bytes / 1024 / 1024).toFixed(1)} MB)` : '');

/** Admin only: the webcam and screen recording of one interview, or a clear label for why it is not (fully) there. */
export function InterviewRecordingCard({ interviewId, recording }: InterviewRecordingCardProps) {
  const [urls, setUrls] = useState<{ webcam?: string; screen?: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const status = recording?.status;
  const hasFiles = status === 'uploaded' || status === 'partial';

  useEffect(() => {
    if (!hasFiles) return undefined;
    let cancelled = false;
    getInterviewRecordingUrls(interviewId)
      .then((data) => {
        if (!cancelled) setUrls(data.urls);
      })
      .catch((failure: unknown) => {
        if (!cancelled) setError(failure instanceof Error && failure.message ? failure.message : 'Could not load the recording.');
      });
    return () => {
      cancelled = true;
    };
  }, [interviewId, hasFiles]);

  return (
    <Card headingLevel={2} title="Recording">
      {!recording && <Alert variant="info">Recording missing: no recording was started for this interview.</Alert>}
      {status === 'started' && (
        <Alert variant="warning">Recording missing: it started but was never uploaded (the tab was probably closed before the interview ended).</Alert>
      )}
      {status === 'failed' && (
        <Alert variant="danger" title="Recording failed">
          <p className={styles.text}>The upload failed. {recording?.errorMessage ?? 'No reason was recorded.'}</p>
        </Alert>
      )}
      {status === 'partial' && (
        <Alert variant="warning" title="Recording partial: only one file was uploaded">
          <p className={styles.text}>{recording?.errorMessage ?? 'The other file is missing.'}</p>
        </Alert>
      )}
      {recording && (
        <p className={styles.meta}>
          {recording.startedAt && <>Started {formatDateTime(recording.startedAt)}. </>}
          {recording.endedAt && <>Ended {formatDateTime(recording.endedAt)}.</>}
        </p>
      )}
      {hasFiles && !urls && !error && (
        <p className={styles.meta} role="status">
          <Spinner size="sm" decorative /> Loading the recording…
        </p>
      )}
      {error && <Alert variant="danger">{error}</Alert>}
      {urls && (
        <div className={styles.players}>
          {urls.webcam ? (
            <figure className={styles.figure}>
              <figcaption>Webcam and microphone{megabytes(recording?.webcamBytes)}</figcaption>
              <video className={styles.video} src={urls.webcam} controls preload="metadata" aria-label="Webcam recording" />
            </figure>
          ) : (
            <p className={styles.meta}>Webcam: missing.</p>
          )}
          {urls.screen ? (
            <figure className={styles.figure}>
              <figcaption>Screen{megabytes(recording?.screenBytes)}</figcaption>
              <video className={styles.video} src={urls.screen} controls preload="metadata" aria-label="Screen recording" />
            </figure>
          ) : (
            <p className={styles.meta}>Screen: missing.</p>
          )}
        </div>
      )}
    </Card>
  );
}

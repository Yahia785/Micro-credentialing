import type { FileKind, FileState, FileStatus, RecorderPhase } from '../../hooks/useInterviewRecorder';
import type { RecordingStatus } from '../../types/interview';
import { Alert, Badge, Button, Spinner } from '../ui';
import type { BadgeVariant } from '../ui';
import styles from './RecordingUploadScreen.module.css';

interface RecordingUploadScreenProps {
  phase: RecorderPhase;
  files: Record<FileKind, FileStatus>;
  outcome: RecordingStatus | null;
  failure: string | null;
  onRetry: () => void;
  /** Where the person goes when the upload is over. */
  onDone: () => void;
  doneLabel: string;
}

const FILE_LABEL: Record<FileKind, string> = { webcam: 'Webcam and microphone', screen: 'Screen' };
const STATE_TEXT: Record<FileState, string> = { recording: 'Recorded', uploading: 'Uploading…', done: 'Uploaded', failed: 'Failed', none: 'Waiting' };
const STATE_VARIANT: Record<FileState, BadgeVariant> = { recording: 'neutral', uploading: 'info', done: 'success', failed: 'danger', none: 'neutral' };

const megabytes = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

/**
 * Shown when the interview has ended: the recording uploads, with a progress bar per file. Nothing here changes the interview.
 */
export function RecordingUploadScreen({ phase, files, outcome, failure, onRetry, onDone, doneLabel }: RecordingUploadScreenProps) {
  const kinds: FileKind[] = ['webcam', 'screen'];
  const doneCount = kinds.filter((kind) => files[kind].state === 'done').length;
  const uploading = phase !== 'finished';

  return (
    <div className={styles.screen} role="status" aria-live="polite">
      {uploading ? (
        <>
          <h2 className={styles.title}>
            <Spinner size="sm" decorative /> Uploading your recording, please don&apos;t close this tab
          </h2>
          <progress className={styles.progress} max={kinds.length} value={doneCount} aria-label="Recording upload progress" />
          <p className={styles.note}>
            {doneCount} of {kinds.length} files uploaded
          </p>
        </>
      ) : (
        <h2 className={styles.title}>{outcome === 'uploaded' ? 'Done, you can close this page' : 'The recording could not be fully uploaded'}</h2>
      )}

      <ul className={styles.files}>
        {kinds.map((kind) => (
          <li key={kind} className={styles.file}>
            <span>{FILE_LABEL[kind]}</span>
            <span className={styles.size}>{files[kind].bytes > 0 ? megabytes(files[kind].bytes) : ''}</span>
            <Badge variant={STATE_VARIANT[files[kind].state]}>{STATE_TEXT[files[kind].state]}</Badge>
          </li>
        ))}
      </ul>

      {!uploading && outcome !== 'uploaded' && (
        <Alert variant="warning" title={outcome === 'partial' ? 'Only one file was uploaded' : 'No file was uploaded'}>
          <p className={styles.alertText}>The interview itself is not affected: your answers are saved. {failure}</p>
          <Button size="sm" variant="secondary" onClick={onRetry}>
            Try uploading again
          </Button>
        </Alert>
      )}

      {!uploading && <Button onClick={onDone}>{doneLabel}</Button>}
    </div>
  );
}

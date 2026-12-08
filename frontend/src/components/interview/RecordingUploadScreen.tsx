import type { RecorderPhase } from '../../hooks/useInterviewRecorder';
import { Button, Spinner } from '../ui';
import styles from './RecordingUploadScreen.module.css';

interface RecordingUploadScreenProps {
  phase: RecorderPhase;
  /** Where the person goes when the upload is over. */
  onDone: () => void;
  doneLabel: string;
}

/**
 * Shown when the interview has ended: a neutral wait while the recording uploads, then "Interview complete" however the upload went.
 * Recording problems are for the admin review page only.
 */
export function RecordingUploadScreen({ phase, onDone, doneLabel }: RecordingUploadScreenProps) {
  return (
    <div className={styles.screen} role="status" aria-live="polite">
      {phase !== 'finished' ? (
        <h2 className={styles.title}>
          <Spinner size="sm" decorative /> Finishing up, please keep this tab open
        </h2>
      ) : (
        <>
          <h2 className={styles.title}>Interview complete</h2>
          <p className={styles.note}>You have completed the interview. Thank you.</p>
          <Button onClick={onDone}>{doneLabel}</Button>
        </>
      )}
    </div>
  );
}

import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { useNavigate, useParams } from 'react-router';
import {
  InterviewApiError,
  abandonInterview,
  answerInterview,
  claimA2Record,
  getA2StudentState,
  getStudentInterview,
  lookupA2Username,
  startA2Interview,
} from '../api/interviews';
import type { CodeVersion } from '../types/interview';
import { CodePanel } from '../components/interview/CodePanel';
import { InterviewChat } from '../components/interview/InterviewChat';
import { InterviewTimer } from '../components/interview/InterviewTimer';
import { RecordingUploadScreen } from '../components/interview/RecordingUploadScreen';
import { ProctoringInstructions } from '../components/proctoring/ProctoringInstructions';
import { Alert, Badge, Button, Card, FormField, Input, PageHeader, Spinner } from '../components/ui';
import { WorkspaceShell } from '../components/workspace/WorkspaceShell';
import { useInterviewController } from '../hooks/useInterviewController';
import { LEAVE_FINAL_MESSAGE, useInterviewLeaveGuard } from '../hooks/useInterviewLeaveGuard';
import { useInterviewRecorder } from '../hooks/useInterviewRecorder';
import { chatFromStudentView, codeVersionLabel, progressLabel } from '../utils/interview';
import { stopStreams, type RecordingStreams } from '../utils/recordingHandoff';
import styles from './CodeInterviewPage.module.css';

const POLL_MS = 2000;
const PREPARE_WAIT_MS = 90000;
const LEAVE_UPLOADING_MESSAGE = 'Leaving now stops the recording upload.';

const BEFORE_YOU_BEGIN = {
  title: 'Before you begin',
  items: [
    'In this session, an AI agent will ask you a few questions about code you already submitted. You type your answers. The session lasts up to 20 minutes.',
    'Your screen and webcam are recorded for the whole session. The recording is used only to check academic integrity and is deleted after review.',
    'To start, we need your permission to record your screen and webcam. Your browser will ask for this when you click Start.',
    'This activity is optional. If you do not want to take part, you can close this page.',
  ],
};

type Phase = 'loading' | 'error' | 'closed' | 'completed' | 'gate' | 'username' | 'ready' | 'preparing' | 'active';

const errorText = (error: unknown) => (error instanceof Error && error.message ? error.message : 'Something went wrong. Please try again.');

/**
 * The student's side of Assignment 02, in one fixed order with no way back:
 *   1. the instructions and the permission page (screen, webcam and microphone are allowed; nothing is recorded yet)
 *   2. the GitHub username
 *   3. their code, with the date it was submitted. From here on the attempt has started: the interview already exists on the server, so
 *      closing the tab or leaving ends it as abandoned and it cannot be taken again.
 *   4. the Start interview button: the recording and the interview timer start at that moment.
 * There is no resuming: coming back to an unfinished interview submits it as it is, and a finished one is never started again.
 */
export function CodeInterviewPage() {
  const { milestoneId = '' } = useParams();
  const navigate = useNavigate();
  const [phase, setPhase] = useState<Phase>('loading');
  const [message, setMessage] = useState<string | null>(null);
  const [username, setUsername] = useState('');
  const [lookingUp, setLookingUp] = useState(false);
  const [notFound, setNotFound] = useState<string | null>(null);
  const [found, setFound] = useState<{ importId: string; code: string; codeVersion: CodeVersion | null } | null>(null);
  const [streams, setStreams] = useState<RecordingStreams | null>(null);
  // Set when Start interview is pressed: the recorder starts with it, not before.
  const [recordingId, setRecordingId] = useState('');
  const [timeLimit, setTimeLimit] = useState<number | null>(null);
  const idRef = useRef('');
  // The session key lives in memory only: a reload loses it, which is the point (an interview is not resumed).
  const keyRef = useRef<string | undefined>(undefined);
  const loadedRef = useRef(false);
  const startedRecordingRef = useRef(false);

  const streamsRef = useRef<RecordingStreams | null>(null);
  streamsRef.current = streams;
  const startedRef = useRef(false);

  const recorder = useInterviewRecorder(recordingId, streams);
  const { finish } = recorder;

  const { chat, loading, loadError, sending, sendError, reload, sendAnswer } = useInterviewController({
    load: async () => chatFromStudentView(await getStudentInterview(idRef.current, { sessionKey: keyRef.current })),
    send: (answer, timing) => answerInterview(idRef.current, answer, timing, keyRef.current),
  });

  // What this student has. Asked once, when the page opens: an unfinished interview found here is submitted as abandoned by the server.
  useEffect(() => {
    if (loadedRef.current) return;
    loadedRef.current = true;
    getA2StudentState(milestoneId)
      .then((state) => {
        setTimeLimit(state.timeLimitMinutes);
        if (state.interview) setPhase(state.justAbandoned ? 'closed' : 'completed');
        // A record linked with no interview means the code was already shown: that attempt is over.
        else setPhase(state.claimed ? 'closed' : 'gate');
      })
      .catch((error: unknown) => {
        setMessage(error instanceof InterviewApiError && error.status === 404 ? 'This assessment is not available.' : errorText(error));
        setPhase('error');
      });
  }, [milestoneId]);

  const lookUp = async (event: FormEvent) => {
    event.preventDefault();
    if (!username.trim()) return;
    setLookingUp(true);
    setNotFound(null);
    try {
      const result = await lookupA2Username(milestoneId, username);
      if (!result.found) {
        setNotFound(result.message);
        return;
      }
      // Seeing the code starts the attempt: the record is linked and the interview is created (the questions are prepared while they read).
      await claimA2Record(milestoneId, result.importId);
      const started = await startA2Interview(milestoneId);
      idRef.current = started.interviewId;
      keyRef.current = started.sessionKey;
      startedRef.current = true;
      setTimeLimit(started.timeLimitMinutes);
      setFound({ importId: result.importId, code: result.code, codeVersion: result.codeVersion });
      setPhase('ready');
    } catch (error) {
      if (error instanceof InterviewApiError && error.status === 409) {
        setPhase(startedRef.current ? 'ready' : 'closed');
      } else if (startedRef.current) {
        setMessage(errorText(error));
        setPhase('error');
      } else {
        setNotFound(errorText(error));
      }
    } finally {
      setLookingUp(false);
    }
  };

  const openInterview = useCallback(async () => {
    const result = await reload();
    if ('chat' in result) {
      setPhase('active');
    } else {
      setMessage(result.error.message);
      setPhase('error');
    }
  }, [reload]);

  // The permission page is done: the streams are kept (not recorded) until Start interview.
  const granted = (webcam: MediaStream, screen: MediaStream) => {
    setStreams({ webcam, screen });
    setPhase('username');
  };

  // Start interview: the recording starts now, and the interview opens (its clock starts) as soon as the questions are ready.
  const startNow = () => {
    setRecordingId(idRef.current);
    setPhase('preparing');
  };

  // Wait until the questions are ready (the server runs the code in the background), at most 90 seconds, then open the interview. Opening starts its clock.
  useEffect(() => {
    if (phase !== 'preparing') return undefined;
    const startedAt = Date.now();
    let cancelled = false;
    let timer: number | undefined;
    const tick = async () => {
      if (cancelled) return;
      try {
        const view = await getStudentInterview(idRef.current, { peek: true });
        if (!cancelled && view.prepareStatus && view.prepareStatus !== 'preparing') {
          void openInterview();
          return;
        }
      } catch {
        // A failed poll is tried again until the wait is over.
      }
      if (Date.now() - startedAt >= PREPARE_WAIT_MS) {
        if (!cancelled) void openInterview();
        return;
      }
      if (!cancelled) timer = window.setTimeout(() => void tick(), POLL_MS);
    };
    timer = window.setTimeout(() => void tick(), 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [phase, openInterview]);

  // Streams that were never used are released when the page goes away.
  useEffect(() => () => { if (streamsRef.current && !startedRecordingRef.current) stopStreams(streamsRef.current); }, []);

  const inProgress = phase === 'active' && chat?.status === 'in_progress';
  const ended = phase === 'active' && !!chat && chat.status !== 'in_progress';
  const uploading = recorder.phase === 'uploading';
  const showUpload = ended && recorder.phase !== 'idle';
  startedRecordingRef.current = recordingId !== '';

  // Leaving while the interview runs ends it for good (it is submitted as it is); while the upload runs only the browser's own warning matters.
  useInterviewLeaveGuard(inProgress || phase === 'ready' || phase === 'preparing' || uploading, {
    message: uploading ? LEAVE_UPLOADING_MESSAGE : LEAVE_FINAL_MESSAGE,
    onConfirm: uploading ? undefined : () => abandonInterview(idRef.current),
  });

  // The interview ended (finished or time up): stop recording and upload. Never changes the interview.
  useEffect(() => {
    if (ended) void finish();
  }, [ended, finish]);

  const leave = () => navigate('/assessments');
  const progress = progressLabel(chat);

  if (phase === 'gate') {
    return <ProctoringInstructions problemTitle="Code interview" intro={BEFORE_YOU_BEGIN} startLabel="Start" onProceed={granted} onCancel={leave} />;
  }

  if (phase === 'preparing' || phase === 'active') {
    return (
      <WorkspaceShell
        label="Code interview"
        exit={undefined}
        title="Assignment 02"
        badges={progress ? <Badge variant="info">{progress}</Badge> : undefined}
        status={inProgress ? <InterviewTimer chat={chat} frozen={sending} /> : undefined}
      >
        {showUpload ? (
          <div className={styles.scrollBody}>
            <RecordingUploadScreen phase={recorder.phase} files={recorder.files} outcome={recorder.outcome} failure={recorder.failure} onRetry={recorder.retry} onDone={leave} doneLabel="Close" />
          </div>
        ) : phase === 'active' && chat ? (
          <InterviewChat
            chat={chat}
            code={chat.status === 'in_progress' ? chat.code : null}
            codeTitle="functions.cpp"
            codeNote={codeVersionLabel(chat.codeVersion)}
            sending={sending}
            sendError={sendError}
            loadError={loadError}
            reloading={loading}
            onSend={sendAnswer}
            onReload={reload}
            endedPanel={
              <div className={styles.ended} role="status">
                <h2 className={styles.endedTitle}>You have completed the interview. Thank you.</h2>
                <Button onClick={leave}>Close</Button>
              </div>
            }
          />
        ) : (
          <div className={styles.scrollBody}>
            <div className={styles.loading}>
              <Spinner decorative />
              <p className={styles.loadingText} role="status">
                Preparing your questions… please keep this tab open{timeLimit ? `. The ${timeLimit} minutes start when the first question appears.` : '.'}
              </p>
            </div>
          </div>
        )}
      </WorkspaceShell>
    );
  }

  return (
    <div className={styles.page}>
      <PageHeader title={phase === 'ready' ? 'Assignment 02' : 'Code interview'} subtitle={phase === 'ready' ? 'Code interview' : undefined} />
      {phase === 'loading' && (
        <p className={styles.muted} role="status">
          <Spinner size="sm" decorative /> Loading…
        </p>
      )}
      {phase === 'error' && (
        <Alert variant="danger" title="Something went wrong">
          <p className={styles.text}>{message}</p>
          <Button size="sm" variant="secondary" onClick={leave}>
            Back to assessments
          </Button>
        </Alert>
      )}
      {phase === 'closed' && (
        <Card headingLevel={2} title="Interview closed">
          <p className={styles.text}>Your interview was closed before it finished. It has been submitted with the answers you gave.</p>
          <Button onClick={leave}>Back to assessments</Button>
        </Card>
      )}
      {phase === 'completed' && (
        <Card headingLevel={2} title="Interview complete">
          <p className={styles.text}>You have completed the interview. Thank you.</p>
          <Button onClick={leave}>Back to assessments</Button>
        </Card>
      )}
      {phase === 'username' && (
        <Card headingLevel={2} title="Find your submission">
          <form className={styles.form} onSubmit={(event) => void lookUp(event)}>
            <FormField label="Your GitHub username" hint="The username you used for the assignment.">
              <Input value={username} onChange={(event) => setUsername(event.target.value)} autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} maxLength={100} />
            </FormField>
            {notFound && <Alert variant="warning">{notFound}</Alert>}
            <div>
              <Button type="submit" loading={lookingUp} disabled={lookingUp || !username.trim()}>
                {lookingUp ? 'Opening your code…' : 'Find my submission'}
              </Button>
            </div>
          </form>
        </Card>
      )}
      {phase === 'ready' && found && (
        <Card headingLevel={2} title="Your code">
          <div className={styles.leaveWarning} role="alert">
            <svg className={styles.leaveWarningIcon} viewBox="0 0 24 24" width="32" height="32" aria-hidden="true" focusable="false">
              <path d="M12 2 1 21h22L12 2Z" fill="currentColor" />
              <path d="M12 9v6M12 17.5v1" stroke="var(--color-warning-subtle-bg)" strokeWidth="2" strokeLinecap="round" fill="none" />
            </svg>
            <p className={styles.leaveWarningText}>If you leave this page, your interview will be abandoned and you will lose your attempt.</p>
          </div>
          <p className={styles.text}>
            This is the code you submitted. When you press Start interview, the recording and the {timeLimit ?? 20}-minute timer start. You cannot go back: leaving this page now ends your
            interview, and it cannot be taken again.
          </p>
          <CodePanel title="functions.cpp" code={found.code} note={codeVersionLabel(found.codeVersion)} collapsible={false} />
          <div className={styles.actions}>
            <Button onClick={startNow}>Start interview</Button>
          </div>
        </Card>
      )}
    </div>
  );
}

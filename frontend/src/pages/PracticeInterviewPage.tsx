import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { answerInterview, getAdminInterview } from '../api/interviews';
import { getMilestone } from '../api/milestones';
import { InterviewChat } from '../components/interview/InterviewChat';
import { InterviewTimer } from '../components/interview/InterviewTimer';
import { RecordingUploadScreen } from '../components/interview/RecordingUploadScreen';
import { ProctoringInstructions } from '../components/proctoring/ProctoringInstructions';
import { Alert, Badge, Button, Spinner } from '../components/ui';
import { WorkspaceShell } from '../components/workspace/WorkspaceShell';
import { useInterviewController } from '../hooks/useInterviewController';
import { LEAVE_INTERVIEW_MESSAGE, useInterviewLeaveGuard } from '../hooks/useInterviewLeaveGuard';
import { useInterviewRecorder } from '../hooks/useInterviewRecorder';
import { clearHeldStreams, peekRecordingStreams, type RecordingStreams } from '../utils/recordingHandoff';
import { chatFromAdminView, importedReviewPath, progressLabel, reviewPath } from '../utils/interview';
import styles from './PracticeInterviewPage.module.css';

const LEAVE_UPLOADING_MESSAGE = 'Leaving now stops the recording upload. The recording of this interview will be missing.';

interface MilestoneWithInterview {
  title?: string;
  interview?: { themes?: Array<{ mainQuestions?: string[] }> };
}

/**
 * An instructor's practice interview, taken through the same full-window workspace a student sees. It ends by returning to the
 * review page with this practice interview selected. For an interview-only assessment (A2 pilot) there is no submission: the route has
 * no submissionId, the code panel shows the imported functions.cpp, and the review page is the interview-only one.
 */
export function PracticeInterviewPage() {
  const { submissionId = '', interviewId = '' } = useParams();
  const interviewOnly = submissionId === '';
  const navigate = useNavigate();
  const [code, setCode] = useState<string | null>(null);
  const [title, setTitle] = useState<string | null>(null);
  const [questionCount, setQuestionCount] = useState<number | null>(null);
  const [milestoneId, setMilestoneId] = useState<string | null>(null);
  const [firstLoadDone, setFirstLoadDone] = useState(false);
  // The server prepares the interview in the background (runs, and for host.v7 the analysis); its clock starts when it is ready.
  const [preparing, setPreparing] = useState(false);
  const sawInProgress = useRef(false);
  // An interview-only practice records the webcam and the screen. The permission page ran before the interview was created (the streams
  // were handed over); without them (a reload) it runs here first, and nothing of the interview loads before it passes.
  const [streams, setStreams] = useState<RecordingStreams | null>(() => (submissionId === '' ? peekRecordingStreams() : null));
  const needsGate = interviewOnly && !streams;
  const recorder = useInterviewRecorder(interviewId, interviewOnly ? streams : null);

  const { chat, loading, loadError, sending, sendError, reload, sendAnswer } = useInterviewController({
    load: async () => {
      // The instructor view carries the code and the problem; the chat is worked out from its turns.
      const view = await getAdminInterview(interviewId);
      setCode(view.code);
      setMilestoneId(view.milestoneId);
      // An interview-only interview has no questions in its assessment: the count is the number of questions of this student's plan.
      if (view.a2) setQuestionCount(view.a2.questions.length || null);
      setPreparing(view.prepareStatus === 'preparing');
      return chatFromAdminView(view, null);
    },
    send: (answer, timing) => answerInterview(interviewId, answer, timing),
  });

  useEffect(() => {
    clearHeldStreams();
  }, []);

  useEffect(() => {
    if (needsGate) return;
    void reload().then(() => setFirstLoadDone(true));
  }, [reload, interviewId, needsGate]);

  // The problem's title and how many main questions it has, for the heading and "Question N of M".
  useEffect(() => {
    if (!milestoneId) return undefined;
    let cancelled = false;
    getMilestone(milestoneId)
      .then((data: { milestone?: MilestoneWithInterview }) => {
        if (cancelled) return;
        setTitle(data.milestone?.title ?? null);
        const themes = data.milestone?.interview?.themes;
        if (Array.isArray(themes) && themes.length > 0) {
          setQuestionCount(themes.reduce((total, theme) => total + (theme.mainQuestions?.length ?? 0), 0) || null);
        }
      })
      .catch(() => {
        // Only the heading and the total are lost; the interview itself still works.
      });
    return () => {
      cancelled = true;
    };
  }, [milestoneId]);

  // While it is preparing, ask again every two seconds until it is ready.
  useEffect(() => {
    if (!preparing) return undefined;
    const timer = window.setTimeout(() => void reload(), 2000);
    return () => window.clearTimeout(timer);
  }, [preparing, reload, chat]);

  const inProgress = chat?.status === 'in_progress';
  const uploading = recorder.phase === 'uploading';
  const showUpload = interviewOnly && !!chat && !inProgress && recorder.phase !== 'idle';
  useInterviewLeaveGuard(inProgress || uploading, { message: uploading ? LEAVE_UPLOADING_MESSAGE : LEAVE_INTERVIEW_MESSAGE });

  // The interview ended (finished or time up): stop recording and upload. Never changes the interview.
  const { finish } = recorder;
  useEffect(() => {
    if (interviewOnly && chat && !inProgress) void finish();
  }, [interviewOnly, chat, inProgress, finish]);

  // When the practice interview ends in front of the instructor, go back to the review with it selected.
  useEffect(() => {
    if (inProgress) sawInProgress.current = true;
    else if (chat && sawInProgress.current && !interviewOnly) navigate(interviewOnly ? importedReviewPath(interviewId) : reviewPath(submissionId, interviewId), { replace: true });
  }, [chat, inProgress, navigate, submissionId, interviewId, interviewOnly]);

  const back = () => navigate(interviewOnly ? importedReviewPath(interviewId) : reviewPath(submissionId, interviewId));
  const view = chat ? { ...chat, questionCount } : null;
  const progress = progressLabel(view);

  if (needsGate) {
    return (
      <ProctoringInstructions
        problemTitle="Practice interview"
        onProceed={(webcam, screen) => setStreams({ webcam, screen })}
        onCancel={back}
      />
    );
  }

  return (
    <WorkspaceShell
      label="Practice interview"
      exit={
        <Button size="sm" variant="secondary" onClick={back} disabled={uploading}>
          Back to review
        </Button>
      }
      title={title ? `Practice interview: ${title}` : 'Practice interview'}
      badges={
        <>
          <Badge variant="warning">Practice</Badge>
          {progress && <Badge variant="info">{progress}</Badge>}
        </>
      }
      status={<InterviewTimer chat={view} frozen={sending} />}
      notice={
        <Alert variant="info">
          This is a practice interview. It uses the same questions, timer and agent as a student&apos;s interview, and it is kept
          separate from the student&apos;s own interview.
        </Alert>
      }
    >
      {showUpload ? (
        <div className={styles.scrollBody}>
          <RecordingUploadScreen
            phase={recorder.phase}
            files={recorder.files}
            outcome={recorder.outcome}
            failure={recorder.failure}
            onRetry={recorder.retry}
            onDone={back}
            doneLabel="Back to review"
          />
        </div>
      ) : view && preparing ? (
        <div className={styles.scrollBody}>
          <Alert variant="info" title="Preparing the practice interview">
            <p className={styles.alertText}>The agent is running the student&apos;s code and reading it. The timer starts when the first question is ready.</p>
          </Alert>
        </div>
      ) : view ? (
        <InterviewChat
          chat={view}
          code={code}
          codeTitle={interviewOnly ? 'functions.cpp' : undefined}
          practice
          sending={sending}
          sendError={sendError}
          loadError={loadError}
          reloading={loading}
          onSend={sendAnswer}
          onReload={reload}
          endedPanel={
            <div className={styles.ended} role="status">
              <h2 className={styles.endedTitle}>Practice interview finished.</h2>
              <p className={styles.endedText}>The conversation and the agent&apos;s checks are on the review page.</p>
              <Button onClick={back}>Back to review</Button>
            </div>
          }
        />
      ) : (
        <div className={styles.scrollBody}>
          {!firstLoadDone && (
            <div className={styles.loading}>
              <Spinner decorative />
              <p className={styles.loadingText} role="status">
                Loading the interview…
              </p>
            </div>
          )}
          {firstLoadDone && (
            <Alert variant="danger" title="Could not load the interview">
              <p className={styles.alertText}>{loadError}</p>
              <Button size="sm" variant="secondary" loading={loading} onClick={() => void reload()}>
                {loading ? 'Retrying…' : 'Try again'}
              </Button>
            </Alert>
          )}
        </div>
      )}
    </WorkspaceShell>
  );
}

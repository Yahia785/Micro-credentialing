import { useId, useState } from 'react';
import type { FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { CourseNotSavedError } from '../../api/assessments';
import type { Assessment, CodingAssessment } from '../../types/assessment';
import type { CompletedMilestone } from '../../types/user';
import { getTypeLabel } from '../../utils/assessments';
import { ImportedPracticePanel } from '../interview/ImportedPracticePanel';
import { Alert, Badge, Button, Card, DifficultyBadge, FormField, Input, StatusBadge } from '../ui';
import styles from './AssessmentCard.module.css';

interface AssessmentCardProps {
  assessment: Assessment;
  /** The student's completedMilestones entry for this assessment, if any. */
  completed: CompletedMilestone | undefined;
  /** Review status of the student's embedded submission ('pending' | 'approved' | 'rejected'). */
  reviewStatus: string | undefined;
  isAdmin: boolean;
  courseSuggestions: string[];
  onOpen: (assessment: Assessment) => void;
  /** Opens the interview of a submitted problem that has one (starts it, or continues where it was). */
  onOpenInterview: (assessment: CodingAssessment, submissionId: string) => void;
  onDelete: (assessment: Assessment) => void;
  /** Saves the course (empty string clears it). Rejects on failure. */
  onSaveCourse: (assessment: Assessment, course: string) => Promise<void>;
}

/** The status badge, shown with text. Coding and embedded keep the statuses they always showed. */
function StatusIndicator({
  assessment,
  completed,
  reviewStatus,
}: Pick<AssessmentCardProps, 'assessment' | 'completed' | 'reviewStatus'>) {
  if (assessment.kind === 'embedded') {
    if (!completed) return null;
    if (reviewStatus === 'approved') return <StatusBadge status="approved" />;
    if (reviewStatus === 'rejected') return <StatusBadge status="rejected" />;
    // Default to pending / under review
    return <StatusBadge status="pending" />;
  }

  // A problem with the interview: under review until the instructor decides, with no grade shown.
  if (completed?.underReview) return <StatusBadge status="pending" />;
  const decision = completed?.proctoringData?.reviewStatus;
  if (completed?.heldForReview && (decision === 'approved' || decision === 'rejected')) {
    return <StatusBadge status={decision} />;
  }

  // Never graded (grading was unavailable): under review, not a score.
  const coding = completed?.proctoringData?.reviewStatus;
  if (completed?.gradingFailed && coding !== 'approved' && coding !== 'rejected') {
    return <StatusBadge status="pending" />;
  }
  if (completed) {
    const passed = completed.score === 100;
    return <Badge variant={passed ? 'success' : 'danger'}>Submitted ({completed.score}%)</Badge>;
  }
  return null;
}

export function AssessmentCard({
  assessment,
  completed,
  reviewStatus,
  isAdmin,
  courseSuggestions,
  onOpen,
  onOpenInterview,
  onDelete,
  onSaveCourse,
}: AssessmentCardProps) {
  const isCompleted = Boolean(completed);
  const [editingCourse, setEditingCourse] = useState(false);
  const [courseDraft, setCourseDraft] = useState(assessment.course ?? '');
  const [saving, setSaving] = useState(false);
  const [courseError, setCourseError] = useState<string | null>(null);
  const [practiceOpen, setPracticeOpen] = useState(false);
  const listId = useId();
  const navigate = useNavigate();
  // An interview-only assessment is not started by writing code: admins practise it on an imported student; students start the interview from here.
  const interviewOnly = assessment.kind === 'coding' && assessment.interviewOnly === true;

  const startEditingCourse = () => {
    setCourseDraft(assessment.course ?? '');
    setCourseError(null);
    setEditingCourse(true);
  };

  const saveCourse = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setCourseError(null);
    try {
      await onSaveCourse(assessment, courseDraft);
      setEditingCourse(false);
    } catch (err) {
      console.error('Failed to update course:', err);
      setCourseError(
        err instanceof CourseNotSavedError
          ? 'The server did not save the course. The backend may be out of date.'
          : 'Could not update the course. Please try again.'
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card
      interactive
      headingLevel={3}
      title={assessment.title}
      actions={<DifficultyBadge difficulty={assessment.difficulty} />}
      footer={
        <div className={styles.footerRow}>
          <small className={styles.added}>Added: {new Date(assessment.createdAt).toLocaleDateString()}</small>

          <div className={styles.actions}>
            {interviewOnly ? (
              isAdmin ? (
                <>
                  <Button size="sm" variant="primary" aria-expanded={practiceOpen} onClick={() => setPracticeOpen((open) => !open)}>
                    {practiceOpen ? 'Hide practice list' : 'Practice as a student'}
                  </Button>
                  <Button size="sm" variant="secondary" onClick={() => navigate('/admin/code-interview-issues')}>
                    What needs a look
                  </Button>
                  <Button size="sm" variant="secondary" onClick={() => navigate('/admin/code-interviews')}>
                    All interviews
                  </Button>
                </>
              ) : (
                <Button size="sm" variant="primary" onClick={() => navigate(`/code-interview/${encodeURIComponent(assessment.milestoneId)}`)}>
                  Start interview
                </Button>
              )
            ) : (
              <Button
                size="sm"
                variant={isCompleted ? 'secondary' : 'primary'}
                onClick={() => onOpen(assessment)}
              >
                {isCompleted ? 'View submission' : 'Start assessment'}
              </Button>
            )}

            {assessment.kind === 'coding' &&
              assessment.interviewEnabled &&
              assessment.language === 'cpp' &&
              completed?.submissionId && (
                <Button size="sm" variant="secondary" onClick={() => onOpenInterview(assessment, completed.submissionId)}>
                  Interview status
                </Button>
              )}

            {isAdmin && (
              <>
                <Button size="sm" variant="ghost" onClick={startEditingCourse} disabled={editingCourse}>
                  Change course
                </Button>
                <Button
                  size="sm"
                  variant="dangerOutline"
                  onClick={(e) => {
                    e.stopPropagation();
                    onDelete(assessment);
                  }}
                >
                  Delete
                </Button>
              </>
            )}
          </div>
        </div>
      }
    >
      {assessment.kind === 'coding' && assessment.concept && <p className={styles.concept}>{assessment.concept}</p>}

      <div className={styles.tags}>
        <Badge variant="info">{getTypeLabel(assessment)}</Badge>
        {isAdmin && assessment.archived && <Badge variant="neutral">Archived</Badge>}
        {isAdmin && assessment.kind === 'coding' && assessment.isHidden && <Badge variant="warning">Hidden</Badge>}
        {assessment.kind === 'coding' && assessment.testCaseCount !== undefined && (
          <Badge variant="neutral">{assessment.testCaseCount} test cases</Badge>
        )}
        {assessment.kind === 'embedded' && <Badge variant="neutral">{assessment.criteriaCount} criteria</Badge>}
        <StatusIndicator assessment={assessment} completed={completed} reviewStatus={reviewStatus} />
      </div>

      {isAdmin && interviewOnly && practiceOpen && <ImportedPracticePanel milestoneId={assessment.milestoneId} />}

      {isAdmin && editingCourse && (
        <form className={styles.courseForm} onSubmit={saveCourse}>
          <FormField label="Course" hint="Leave empty to show this assessment under “No course”.">
            <Input
              type="text"
              list={listId}
              value={courseDraft}
              onChange={(e) => setCourseDraft(e.target.value)}
              maxLength={80}
            />
          </FormField>
          <datalist id={listId}>
            {courseSuggestions.map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
          {courseError && <Alert variant="danger">{courseError}</Alert>}
          <div className={styles.actions}>
            <Button type="submit" size="sm" loading={saving}>
              {saving ? 'Saving…' : 'Save course'}
            </Button>
            <Button size="sm" variant="secondary" onClick={() => setEditingCourse(false)} disabled={saving}>
              Cancel
            </Button>
          </div>
        </form>
      )}
    </Card>
  );
}

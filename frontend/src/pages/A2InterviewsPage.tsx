import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { getA2Interviews } from '../api/interviews';
import { ShowArchivedToggle } from '../components/ShowArchivedToggle';
import { Alert, Badge, Button, Card, FormField, Input, PageHeader, Spinner } from '../components/ui';
import type { A2InterviewRow } from '../types/interview';
import { formatDateTime, importedReviewPath } from '../utils/interview';
import styles from './A2InterviewsPage.module.css';

const STATUS_VARIANT = { finished: 'success', abandoned: 'warning', 'in progress': 'info' } as const;

const RECORDING_TEXT: Record<string, string> = {
  uploaded: 'Uploaded',
  started: 'Not uploaded',
  partial: 'Partial (one file)',
  failed: 'Failed',
};

/** Admin: every student interview of the Code Interview, newest first, with a filter on email or GitHub username. */
export function A2InterviewsPage() {
  const navigate = useNavigate();
  const [rows, setRows] = useState<A2InterviewRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [filter, setFilter] = useState('');

  const load = useCallback(async () => {
    setError(null);
    try {
      setRows(await getA2Interviews(showArchived));
    } catch (failure) {
      setError(failure instanceof Error && failure.message ? failure.message : 'Could not load the list.');
    }
  }, [showArchived]);

  useEffect(() => {
    void load();
  }, [load]);

  const shown = useMemo(() => {
    const wanted = filter.trim().toLowerCase();
    if (!rows || !wanted) return rows;
    return rows.filter((row) => (row.email ?? '').toLowerCase().includes(wanted) || (row.githubUsername ?? '').toLowerCase().includes(wanted));
  }, [rows, filter]);

  return (
    <div className={styles.page}>
      <PageHeader
        title="Code Interview: all interviews"
        subtitle="Assignment 02"
        actions={
          <>
            <ShowArchivedToggle checked={showArchived} onChange={setShowArchived} />
            <Button variant="secondary" onClick={() => navigate('/assessments')}>
              Back to assessments
            </Button>
          </>
        }
      />
      {error && (
        <Alert variant="danger">
          <p className={styles.text}>{error}</p>
          <Button size="sm" variant="secondary" onClick={() => void load()}>
            Try again
          </Button>
        </Alert>
      )}
      {!error && rows === null && (
        <p className={styles.muted} role="status">
          <Spinner size="sm" decorative /> Loading…
        </p>
      )}
      {rows !== null && rows.length === 0 && <Alert variant="info">No student has started the interview yet.</Alert>}
      {rows !== null && rows.length > 0 && shown && (
        <Card headingLevel={2} title={`${shown.length} of ${rows.length} ${rows.length === 1 ? 'interview' : 'interviews'}`}>
          <div className={styles.filter}>
            <FormField label="Filter by email or GitHub username">
              <Input value={filter} onChange={(event) => setFilter(event.target.value)} autoComplete="off" spellCheck={false} />
            </FormField>
          </div>
          {shown.length === 0 ? (
            <p className={styles.muted}>No interview matches that text.</p>
          ) : (
            <div className={styles.scroller}>
              <table className={styles.table}>
                <caption className={styles.caption}>Student interviews, newest first</caption>
                <thead>
                  <tr>
                    <th scope="col">Student</th>
                    <th scope="col">GitHub username</th>
                    <th scope="col">Started</th>
                    <th scope="col">Finished</th>
                    <th scope="col">Status</th>
                    <th scope="col">Recording</th>
                    <th scope="col">Answers</th>
                    <th scope="col">Review</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((row) => (
                    <tr key={row.interviewId}>
                      <td>
                        {row.email ?? row.userId}
                        {row.archived && <div className={styles.muted}>Archived assessment</div>}
                      </td>
                      <td>{row.githubUsername ?? <span className={styles.muted}>unknown</span>}</td>
                      <td>{formatDateTime(row.startedAt)}</td>
                      <td>{row.endedAt ? formatDateTime(row.endedAt) : <span className={styles.muted}>not finished</span>}</td>
                      <td>
                        <Badge variant={STATUS_VARIANT[row.status]}>{row.status}</Badge>
                        {row.timedOut && <div className={styles.muted}>time ran out</div>}
                      </td>
                      <td>{row.recording ? (RECORDING_TEXT[row.recording] ?? row.recording) : <span className={styles.muted}>none</span>}</td>
                      <td>{row.answers}</td>
                      <td>
                        <Link to={importedReviewPath(row.interviewId)}>Open review</Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}
    </div>
  );
}

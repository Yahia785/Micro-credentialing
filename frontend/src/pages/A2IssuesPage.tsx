import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { getA2Issues } from '../api/interviews';
import { ShowArchivedToggle } from '../components/ShowArchivedToggle';
import { Alert, Button, Card, PageHeader, Spinner } from '../components/ui';
import type { A2IssueRow } from '../types/interview';
import { formatDateTime, importedReviewPath } from '../utils/interview';
import styles from './A2IssuesPage.module.css';

/** Admin: what needs a look in the interview-only flow (usernames not found, abandoned interviews, recording problems, checker system errors). */
export function A2IssuesPage() {
  const navigate = useNavigate();
  const [rows, setRows] = useState<A2IssueRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      setRows(await getA2Issues(showArchived));
    } catch (failure) {
      setError(failure instanceof Error && failure.message ? failure.message : 'Could not load the list.');
    }
  }, [showArchived]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className={styles.page}>
      <PageHeader
        title="Code Interview: what needs a look"
        subtitle="Usernames not found, abandoned interviews, recordings that are missing, failed or partial, and steps the checker could not decide"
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
      {rows !== null && rows.length === 0 && <Alert variant="info">Nothing needs a look.</Alert>}
      {rows !== null && rows.length > 0 && (
        <Card headingLevel={2} title={`${rows.length} ${rows.length === 1 ? 'item' : 'items'}`}>
          <div className={styles.scroller}>
            <table className={styles.table}>
              <caption className={styles.caption}>Items that need a look, newest first</caption>
              <thead>
                <tr>
                  <th scope="col">User</th>
                  <th scope="col">When</th>
                  <th scope="col">What</th>
                  <th scope="col">Interview</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row, index) => (
                  <tr key={`${row.userId}-${row.at}-${index}`}>
                    <td>
                      {row.user}
                      {row.username && <div className={styles.muted}>typed: {row.username}</div>}
                    </td>
                    <td>{formatDateTime(row.at)}</td>
                    <td>
                      <ul className={styles.issues}>
                        {row.issues.map((issue) => (
                          <li key={issue}>{issue}</li>
                        ))}
                      </ul>
                    </td>
                    <td>{row.interviewId ? <Link to={importedReviewPath(row.interviewId)}>Open review</Link> : <span className={styles.muted}>none</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
}

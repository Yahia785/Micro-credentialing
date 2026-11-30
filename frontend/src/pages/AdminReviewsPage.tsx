import { useState } from 'react';
import { PageHeader } from '../components/ui';
import { ShowArchivedToggle } from '../components/ShowArchivedToggle';
import { AdminReviewsTab } from '../components/AdminReviewsTab';
import styles from './AdminReviewsPage.module.css';

export function AdminReviewsPage() {
  const [showArchived, setShowArchived] = useState(false);
  return (
    <div className={styles.page}>
      <PageHeader title="Reviews" subtitle="Review proctored submissions and issue credentials." actions={<ShowArchivedToggle checked={showArchived} onChange={setShowArchived} />} />
      <AdminReviewsTab includeArchived={showArchived} />
    </div>
  );
}

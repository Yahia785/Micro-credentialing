import { createBrowserRouter, Navigate } from 'react-router';
import type { RouteObject } from 'react-router';
import { AppLayout } from './AppLayout';
import { RequireAdmin } from './RequireAdmin';
import { AdminReviewsPage } from '../pages/AdminReviewsPage';
import { A2InterviewsPage } from '../pages/A2InterviewsPage';
import { A2IssuesPage } from '../pages/A2IssuesPage';
import { AssessmentsPage } from '../pages/AssessmentsPage';
import { CodeInterviewPage } from '../pages/CodeInterviewPage';
import { CredentialsPage } from '../pages/CredentialsPage';
import { InterviewReviewPage } from '../pages/InterviewReviewPage';
import { ImportedInterviewReviewPage } from '../pages/ImportedInterviewReviewPage';
import { NotFoundPage } from '../pages/NotFoundPage';
import { PracticeInterviewPage } from '../pages/PracticeInterviewPage';
import { ProfilePage } from '../pages/ProfilePage';

/** Route metadata read by AppLayout to set the document title. */
export interface RouteHandle {
  title: string;
}

const devRoutes: RouteObject[] = import.meta.env.DEV
  ? [
      {
        path: 'dev/ui',
        handle: { title: 'UI components' } satisfies RouteHandle,
        // Lazy so the showcase is left out of production builds entirely.
        lazy: async () => ({ Component: (await import('../pages/dev/UiShowcase')).default }),
      },
    ]
  : [];

export const router = createBrowserRouter([
  {
    path: '/',
    element: <AppLayout />,
    children: [
      // Phase 2 replaces this redirect with a dashboard.
      { index: true, element: <Navigate to="/assessments" replace /> },
      {
        path: 'assessments',
        element: <AssessmentsPage />,
        handle: { title: 'Assessments' } satisfies RouteHandle,
      },
      // The old per-kind pages now live on the single Assessments page.
      { path: 'assessments/coding', element: <Navigate to="/assessments" replace /> },
      { path: 'assessments/embedded', element: <Navigate to="/assessments" replace /> },
      {
        path: 'credentials',
        element: <CredentialsPage />,
        handle: { title: 'Credentials' } satisfies RouteHandle,
      },
      {
        path: 'profile',
        element: <ProfilePage />,
        handle: { title: 'Profile' } satisfies RouteHandle,
      },
      {
        path: 'admin/reviews',
        element: (
          <RequireAdmin>
            <AdminReviewsPage />
          </RequireAdmin>
        ),
        handle: { title: 'Reviews' } satisfies RouteHandle,
      },
      {
        path: 'admin/reviews/:submissionId/interview',
        element: (
          <RequireAdmin>
            <InterviewReviewPage />
          </RequireAdmin>
        ),
        handle: { title: 'Interview review' } satisfies RouteHandle,
      },
      {
        path: 'admin/reviews/:submissionId/interview/practice/:interviewId',
        element: (
          <RequireAdmin>
            <PracticeInterviewPage />
          </RequireAdmin>
        ),
        handle: { title: 'Practice interview' } satisfies RouteHandle,
      },
      // Interview-only assessments (A2 pilot): practice on an imported record, and the review of that interview. No submission is involved.
      {
        path: 'admin/practice/:interviewId',
        element: (
          <RequireAdmin>
            <PracticeInterviewPage />
          </RequireAdmin>
        ),
        handle: { title: 'Practice interview' } satisfies RouteHandle,
      },
      {
        path: 'admin/interviews/:interviewId',
        element: (
          <RequireAdmin>
            <ImportedInterviewReviewPage />
          </RequireAdmin>
        ),
        handle: { title: 'Interview review' } satisfies RouteHandle,
      },
      {
        path: 'admin/code-interviews',
        element: (
          <RequireAdmin>
            <A2InterviewsPage />
          </RequireAdmin>
        ),
        handle: { title: 'Code Interview: all interviews' } satisfies RouteHandle,
      },
      {
        path: 'admin/code-interview-issues',
        element: (
          <RequireAdmin>
            <A2IssuesPage />
          </RequireAdmin>
        ),
        handle: { title: 'Code Interview: what needs a look' } satisfies RouteHandle,
      },
      // The student side of the interview-only assessment (A2 pilot): link the submission, then take the one interview.
      {
        path: 'code-interview/:milestoneId',
        element: <CodeInterviewPage />,
        handle: { title: 'Code Interview' } satisfies RouteHandle,
      },
      ...devRoutes,
      {
        path: '*',
        element: <NotFoundPage />,
        handle: { title: 'Page not found' } satisfies RouteHandle,
      },
    ],
  },
]);

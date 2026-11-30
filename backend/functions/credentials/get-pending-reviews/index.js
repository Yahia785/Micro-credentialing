const { getPendingReviews } = require('/opt/nodejs/db/proctoring-reviews');
const { getUser } = require('/opt/nodejs/db/users');
const { getMilestone } = require('/opt/nodejs/db/milestones');
const { withHandler } = require('/opt/nodejs/middleware/handler');
const { successResponse } = require('/opt/nodejs/utils/responses');
const { errorResponse } = require('/opt/nodejs/utils/errors');
const log = require('/opt/nodejs/utils/logger');
const { isArchived, wantsArchived } = require('/opt/nodejs/utils/assessment-view');

/**
 * Lambda Handler: Get Pending Proctoring Reviews
 * Endpoint: GET /proctoring/pending-reviews
 * Authorization: Admin only
 */
exports.handler = withHandler(async (ctx) => {
  const authenticatedUserId = ctx.userId;

  // Check if user is admin
  const user = await getUser(authenticatedUserId);
  if (!user || user.role !== 'admin') {
    return errorResponse(403, 'Forbidden: Admin access required');
  }

  log.info('Fetching pending reviews');

  const filter = ctx.queryParams?.filter || 'all'; // 'passed', 'failed', or 'all'

  // Get all submissions pending review
  const pendingSubmissions = await getPendingReviews(100, filter);

  // Enrich with milestone and user information
  const enrichedSubmissions = await Promise.all(
    pendingSubmissions.map(async (submission) => {
      const milestone = await getMilestone(submission.milestoneId);
      const submitter = await getUser(submission.userId);

      return {
        ...submission,
        milestoneArchived: isArchived(milestone),
        problemTitle: milestone?.title || 'Unknown Problem',
        studentName: submitter?.name || 'Unknown Student',
        studentEmail: submitter?.email || 'Unknown Email',
        milestoneType: submission.type || 'coding',
        rubricResults: submission.rubricResults || [],
        passedCriteria: submission.passedCriteria || 0,
        totalCriteria: submission.totalCriteria || 0
      };
    })
  );

  // Reviews of archived assessments stay in the database but are left out unless asked for (?includeArchived=1).
  const shown = wantsArchived(ctx.queryParams) ? enrichedSubmissions : enrichedSubmissions.filter((s) => !s.milestoneArchived);

  log.info('Pending reviews found', { count: shown.length });

  return successResponse(200, {
    submissions: shown,
    count: shown.length
  });
});

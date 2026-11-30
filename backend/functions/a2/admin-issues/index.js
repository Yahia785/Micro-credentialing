const { listIssues } = require('/opt/nodejs/services/a2-student');
const { withHandler } = require('/opt/nodejs/middleware/handler');
const { wantsArchived } = require('/opt/nodejs/utils/assessment-view');
const { successResponse } = require('/opt/nodejs/utils/responses');

/**
 * Lambda Handler: what needs a look in the interview-only flow
 * Endpoint: GET /a2/admin/issues
 * Authorization: Admin only
 * ?includeArchived=1 also lists rows of archived assessments.
 * Rows: usernames not found, abandoned interviews, recordings missing / failed / partial, steps with a system error.
 */
exports.handler = withHandler(async (ctx) => successResponse(200, await listIssues({ includeArchived: wantsArchived(ctx.queryParams) })), { requireAdmin: true });

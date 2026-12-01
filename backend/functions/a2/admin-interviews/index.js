const { listInterviews } = require('/opt/nodejs/services/a2-admin');
const { withHandler } = require('/opt/nodejs/middleware/handler');
const { wantsArchived } = require('/opt/nodejs/utils/assessment-view');
const { successResponse } = require('/opt/nodejs/utils/responses');

/**
 * Lambda Handler: every student interview of the interview-only flow (not practice ones)
 * Endpoint: GET /a2/admin/interviews
 * Authorization: Admin only
 * ?includeArchived=1 also lists interviews of archived assessments.
 */
exports.handler = withHandler(async (ctx) => successResponse(200, await listInterviews({ includeArchived: wantsArchived(ctx.queryParams) })), { requireAdmin: true });

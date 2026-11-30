const { listIssues } = require('/opt/nodejs/services/a2-student');
const { withHandler } = require('/opt/nodejs/middleware/handler');
const { successResponse } = require('/opt/nodejs/utils/responses');

/**
 * Lambda Handler: what needs a look in the interview-only flow
 * Endpoint: GET /a2/admin/issues
 * Authorization: Admin only
 * Rows: usernames not found, abandoned interviews, recordings missing / failed / partial, steps with a system error.
 */
exports.handler = withHandler(async () => successResponse(200, await listIssues()), { requireAdmin: true });

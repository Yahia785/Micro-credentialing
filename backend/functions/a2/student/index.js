const student = require('/opt/nodejs/services/a2-student');
const { withHandler } = require('/opt/nodejs/middleware/handler');
const { successResponse } = require('/opt/nodejs/utils/responses');
const { errorResponse } = require('/opt/nodejs/utils/errors');

/**
 * Lambda Handler: the student side of the interview-only flow (A2 pilot)
 * Endpoints (any authenticated student who may see the assessment):
 *   GET  /a2/student?milestoneId=        what this student has: linked record, interview, how it ended
 *   POST /a2/student/lookup              { milestoneId, username }  -> { found, importId, code } or { found: false, message }
 *   POST /a2/student/claim               { milestoneId, importId }  -> links the record to the account
 *   POST /a2/student/start               { milestoneId }            -> creates the one interview (with its session key)
 */
exports.handler = withHandler(async (ctx) => {
  const method = ctx.event.httpMethod;
  const path = String(ctx.event.path || '');
  const userId = ctx.userId;

  if (method === 'GET') {
    return successResponse(200, await student.getState({ userId, milestoneId: ctx.queryParams && ctx.queryParams.milestoneId }));
  }
  if (method === 'POST' && path.endsWith('/lookup')) {
    return successResponse(200, await student.lookup({ userId, milestoneId: ctx.body.milestoneId, username: ctx.body.username }));
  }
  if (method === 'POST' && path.endsWith('/claim')) {
    return successResponse(200, await student.claim({ userId, milestoneId: ctx.body.milestoneId, importId: ctx.body.importId }));
  }
  if (method === 'POST' && path.endsWith('/start')) {
    return successResponse(201, await student.start({ userId, milestoneId: ctx.body.milestoneId }));
  }
  return errorResponse(404, 'Not found');
});

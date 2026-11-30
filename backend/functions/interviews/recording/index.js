const { saveRecordingInfo } = require('/opt/nodejs/services/interview-recording');
const { withHandler } = require('/opt/nodejs/middleware/handler');
const { successResponse } = require('/opt/nodejs/utils/responses');
const { errorResponse } = require('/opt/nodejs/utils/errors');

/**
 * Lambda Handler: Save the recording status of an interview
 * Endpoint: POST /interviews/{interviewId}/recording
 * Authorization: Interview owner only
 * Body: { status: started|uploaded|partial|failed, webcamKey?, screenKey?, webcamBytes?, screenBytes?, startedAt?, endedAt?, errorMessage? }
 */
exports.handler = withHandler(async (ctx) => {
  const interviewId = ctx.pathParams.interviewId;
  if (!interviewId) {
    return errorResponse(400, 'Interview ID is required');
  }
  const result = await saveRecordingInfo({ userId: ctx.userId, interviewId, body: ctx.body });
  return successResponse(200, result);
});

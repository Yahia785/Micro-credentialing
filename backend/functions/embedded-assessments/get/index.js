const { getEmbeddedAssessment, getAllEmbeddedAssessments } = require('/opt/nodejs/db/embedded-assessments');
const { withHandler } = require('/opt/nodejs/middleware/handler');
const { successResponse } = require('/opt/nodejs/utils/responses');
const { errorResponse } = require('/opt/nodejs/utils/errors');
const log = require('/opt/nodejs/utils/logger');
const { viewerFor, canSeeProblem, isArchived, wantsArchived, forViewer } = require('/opt/nodejs/utils/assessment-view');

/**
 * Lambda Handler: Get Embedded Assessment(s)
 * Endpoint: GET /embedded-assessments (all)
 * Endpoint: GET /embedded-assessments/{assessmentId} (single)
 * Authorization: Any authenticated user
 */
exports.handler = withHandler(async (ctx) => {
  const assessmentId = ctx.pathParams.assessmentId;

  // Students get criteriaCount only; the rubric text is shown after their submission is reviewed.
  const viewer = await viewerFor(ctx.userId);
  const isAdmin = viewer.isAdmin;

  if (assessmentId) {
    log.info('Getting embedded assessment', { assessmentId });

    const assessment = await getEmbeddedAssessment(assessmentId);

    if (!assessment || !canSeeProblem(assessment, ctx.userId, viewer)) {
      return errorResponse(404, 'Embedded assessment not found');
    }

    return successResponse(200, { assessment: forViewer(assessment, isAdmin) });

  } else {
    log.info('Getting all embedded assessments');

    const assessments = await getAllEmbeddedAssessments();

    return successResponse(200, { assessments: assessments
      .filter((a) => canSeeProblem(a, ctx.userId, viewer) && (!isArchived(a) || (isAdmin && wantsArchived(ctx.queryParams))))
      .map((a) => forViewer(a, isAdmin)) });
  }
});

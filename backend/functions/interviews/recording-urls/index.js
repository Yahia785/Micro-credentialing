const { S3Client, GetObjectCommand } = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');
const { getRecordingUrls } = require('/opt/nodejs/services/interview-recording');
const { withHandler } = require('/opt/nodejs/middleware/handler');
const { successResponse } = require('/opt/nodejs/utils/responses');
const { errorResponse } = require('/opt/nodejs/utils/errors');

const s3Client = new S3Client({ region: process.env.AWS_REGION || 'us-east-1' });
const BUCKET_NAME = process.env.PROCTORING_BUCKET_NAME || 'micro-credentialing-recordings';
const EXPIRES_IN = 3600;

/**
 * Lambda Handler: Presigned playback URLs for the recording of an interview
 * Endpoint: GET /interviews/{interviewId}/recording-urls
 * Authorization: Admin only
 */
exports.handler = withHandler(async (ctx) => {
  const interviewId = ctx.pathParams.interviewId;
  if (!interviewId) {
    return errorResponse(400, 'Interview ID is required');
  }
  const result = await getRecordingUrls({
    interviewId,
    presign: (key) => getSignedUrl(s3Client, new GetObjectCommand({ Bucket: BUCKET_NAME, Key: key }), { expiresIn: EXPIRES_IN }),
  });
  return successResponse(200, { ...result, expiresIn: EXPIRES_IN });
}, { requireAdmin: true });

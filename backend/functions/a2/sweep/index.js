const { sweep } = require('/opt/nodejs/services/a2-student');
const log = require('/opt/nodejs/utils/logger');

/**
 * Scheduled (not an API route): flags interview-only interviews as abandoned when their time limit passed without a finish,
 * so they are flagged even when the student never comes back.
 */
exports.handler = async () => {
  try {
    return await sweep();
  } catch (error) {
    log.error('Abandon sweep failed', { error: error.name });
    throw error;
  }
};

/** The one place to set the submission deadline that the "no submission found" message names. */
const SUBMISSION_DEADLINE = 'September 17, 2026, 11:59 PM';

/** How long after its time limit an unfinished interview waits before the sweep flags it abandoned (a student still on the page ends it themselves first). */
const SWEEP_GRACE_MS = 3 * 60000;

const notFoundMessage = () => `No submission was found for this GitHub username before the deadline (${SUBMISSION_DEADLINE}). Check the spelling, or contact your instructor.`;

module.exports = { SUBMISSION_DEADLINE, SWEEP_GRACE_MS, notFoundMessage };

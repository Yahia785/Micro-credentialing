const ALLOWED_SUFFIX = '@vt.edu';
const REJECTION = 'Please sign up with your @vt.edu email';

/**
 * Cognito pre sign-up trigger. A self sign-up is accepted only with an @vt.edu email; it is then confirmed and its email marked verified,
 * so no verification email is sent. Users created by an admin and other sign-up sources pass through unchanged. Existing users are not affected.
 */
exports.handler = async (event) => {
  if (event.triggerSource !== 'PreSignUp_SignUp') return event;

  const email = String((event.request && event.request.userAttributes && event.request.userAttributes.email) || '').trim().toLowerCase();
  if (!email.endsWith(ALLOWED_SUFFIX) || email.length === ALLOWED_SUFFIX.length || email.slice(0, -ALLOWED_SUFFIX.length).includes('@')) {
    throw new Error(REJECTION);
  }

  event.response = { ...(event.response || {}), autoConfirmUser: true, autoVerifyEmail: true };
  return event;
};

exports.REJECTION = REJECTION;

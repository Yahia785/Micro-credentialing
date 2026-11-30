const { handler, REJECTION } = require('../../../functions/auth/pre-signup/index.js');

const signUp = (email, triggerSource = 'PreSignUp_SignUp') => ({ triggerSource, userName: email, request: { userAttributes: { email } }, response: {} });

describe('Cognito pre sign-up trigger', () => {
  it('accepts an @vt.edu email, confirms the user and verifies the email', async () => {
    const result = await handler(signUp('student@vt.edu'));
    expect(result.response).toMatchObject({ autoConfirmUser: true, autoVerifyEmail: true });
  });

  it('accepts any letter case and surrounding spaces', async () => {
    const result = await handler(signUp('  Student@VT.EDU '));
    expect(result.response.autoConfirmUser).toBe(true);
  });

  it.each(['student@gmail.com', 'student@vt.edu.evil.com', 'student@notvt.edu', 'student@cs.vt.edu', '@vt.edu', 'a@b@vt.edu', '', 'vt.edu'])('rejects %p', async (email) => {
    await expect(handler(signUp(email))).rejects.toThrow('Please sign up with your @vt.edu email');
  });

  it('rejects a sign-up with no email', async () => {
    await expect(handler({ triggerSource: 'PreSignUp_SignUp', request: { userAttributes: {} }, response: {} })).rejects.toThrow(REJECTION);
  });

  it('leaves users created by an admin and other sign-up sources unchanged', async () => {
    const admin = signUp('someone@gmail.com', 'PreSignUp_AdminCreateUser');
    expect(await handler(admin)).toEqual(admin);
  });
});

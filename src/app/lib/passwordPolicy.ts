/**
 * Client-side mirror of the backend password policy for NEW passwords (account creation, Admin reset, self-service change).
 * The backend (`backend/apps/identity/password_policy.py`) is the authority and also rejects commonly used passwords, which the
 * browser cannot check; this only gives immediate, matching feedback for the other rules. It is never applied to a password being
 * typed to log in or to a "current password" field, so existing accounts are unaffected.
 *
 * Rules: 8 to 64 characters, at least one number, at least one special character. No required upper/lower-case mix.
 */

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 64;

export const PASSWORD_HINT = `Use ${PASSWORD_MIN_LENGTH} to ${PASSWORD_MAX_LENGTH} characters with at least one number and one special character (such as ! @ # $ %). Very common passwords are not accepted.`;

export const PASSWORD_MESSAGES = {
  tooShort: `Password must be at least ${PASSWORD_MIN_LENGTH} characters long.`,
  tooLong: `Password must be ${PASSWORD_MAX_LENGTH} characters or fewer.`,
  noNumber: "Password must include at least one number.",
  noSpecial: "Password must include at least one special character, such as ! @ # $ % or ?.",
} as const;

/** Every rule the password breaks (empty = acceptable here). Length counts characters, not UTF-16 units, like the backend. */
export function passwordProblems(password: string): string[] {
  const problems: string[] = [];
  const length = Array.from(password).length;
  if (length < PASSWORD_MIN_LENGTH) problems.push(PASSWORD_MESSAGES.tooShort);
  if (length > PASSWORD_MAX_LENGTH) problems.push(PASSWORD_MESSAGES.tooLong);
  if (!/[0-9]/.test(password)) problems.push(PASSWORD_MESSAGES.noNumber);
  if (!/[^\p{L}\p{N}\s]/u.test(password)) problems.push(PASSWORD_MESSAGES.noSpecial);
  return problems;
}

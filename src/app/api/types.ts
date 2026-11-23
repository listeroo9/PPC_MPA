/** Protected Authority state in the session payload: no enrollment, enrollment waiting, or active holder. */
export type AuthorityState = "none" | "pending" | "active";

export interface AuthUserResponse {
  id: string;
  email: string;
  name: string;
  role: "Admin" | "Staff";
  status: "active" | "inactive" | "suspended";
  mustChangePassword: boolean;
  authority?: AuthorityState;
}

export interface TokenPairResponse {
  access: string;
  refresh: string;
  user?: AuthUserResponse;
}

export interface LoginMfaChallengeResponse {
  challenge_id: string;
  purpose: "login_mfa";
  expires_at: string;
  resend_available_at: string;
  message?: string;
}

export interface EmailVerificationChallengeResponse {
  challenge_id: string;
  purpose: "email_verification";
  expires_at: string;
  resend_available_at: string;
  masked_email: string;
  message?: string;
}

export interface AuthenticatedSessionResponse extends TokenPairResponse {
  user: AuthUserResponse;
}

export type PasswordLoginResponse =
  | LoginMfaChallengeResponse
  | EmailVerificationChallengeResponse;

export interface LoginMfaChallenge {
  mfaRequired: true;
  challengeId: string;
  expiresAt: string;
  resendAvailableAt: string;
}

export interface EmailVerificationChallenge {
  emailVerificationRequired: true;
  challengeId: string;
  expiresAt: string;
  resendAvailableAt: string;
  maskedEmail: string;
}

export type LoginChallenge = LoginMfaChallenge | EmailVerificationChallenge;

export interface RefreshRequest {
  refresh: string;
}

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: "admin" | "staff";
  status: "active" | "inactive" | "suspended";
  mustChangePassword: boolean;
  authority?: AuthorityState;
}

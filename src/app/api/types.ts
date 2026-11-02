export interface AuthUserResponse {
  id: string;
  email: string;
  name: string;
  role: "Admin" | "Staff";
  status: "active" | "inactive" | "suspended";
  mustChangePassword: boolean;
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

export interface AuthenticatedSessionResponse extends TokenPairResponse {
  user: AuthUserResponse;
}

export type PasswordLoginResponse =
  | LoginMfaChallengeResponse
  | AuthenticatedSessionResponse;

export interface LoginMfaChallenge {
  mfaRequired: true;
  challengeId: string;
  expiresAt: string;
  resendAvailableAt: string;
}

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
}

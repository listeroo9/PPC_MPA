import { api } from "./client.ts";
import { ApiError } from "./errors.ts";
import { authTokenStore } from "./tokenStore.ts";
import type {
  AuthenticatedSessionResponse,
  AuthUser,
  AuthUserResponse,
  EmailVerificationChallenge,
  EmailVerificationChallengeResponse,
  LoginChallenge,
  LoginMfaChallenge,
  LoginMfaChallengeResponse,
  PasswordLoginResponse,
  TokenPairResponse,
} from "./types.ts";

export function mapAuthUser(response: AuthUserResponse): AuthUser {
  if (
    !response ||
    typeof response !== "object" ||
    typeof response.id !== "string" ||
    typeof response.email !== "string" ||
    typeof response.name !== "string" ||
    typeof response.role !== "string" ||
    typeof response.status !== "string" ||
    typeof response.mustChangePassword !== "boolean"
  ) {
    throw new ApiError("The server returned an invalid account response.", {
      code: "INVALID_AUTH_RESPONSE",
    });
  }
  if (response.role !== "Admin" && response.role !== "Staff") {
    throw new ApiError("The server returned an unsupported account role.", {
      code: "INVALID_AUTH_ROLE",
    });
  }
  if (response.status !== "active") {
    throw new ApiError("This account is not active. Contact an administrator.", {
      code: "ACCOUNT_INACTIVE",
    });
  }
  return {
    id: response.id,
    email: response.email,
    name: response.name,
    role: response.role === "Admin" ? "admin" : "staff",
    status: response.status,
    mustChangePassword: response.mustChangePassword,
    authority: response.authority === "pending" || response.authority === "active" ? response.authority : "none",
  };
}

function validateTokenPair(pair: TokenPairResponse): void {
  if (!pair || typeof pair.access !== "string" || typeof pair.refresh !== "string") {
    throw new ApiError("The server returned an invalid login response.", {
      code: "INVALID_TOKEN_RESPONSE",
    });
  }
}

function isMfaChallengeResponse(
  response: PasswordLoginResponse | LoginMfaChallengeResponse,
): response is LoginMfaChallengeResponse {
  return Boolean(
    response
    && typeof response === "object"
    && "challenge_id" in response
    && typeof response.challenge_id === "string"
    && response.purpose === "login_mfa"
    && typeof response.expires_at === "string"
    && Number.isFinite(Date.parse(response.expires_at))
    && typeof response.resend_available_at === "string"
    && Number.isFinite(Date.parse(response.resend_available_at)),
  );
}

function isEmailVerificationChallengeResponse(
  response: PasswordLoginResponse | EmailVerificationChallengeResponse,
): response is EmailVerificationChallengeResponse {
  return Boolean(
    response
    && typeof response === "object"
    && "challenge_id" in response
    && typeof response.challenge_id === "string"
    && response.purpose === "email_verification"
    && typeof response.expires_at === "string"
    && Number.isFinite(Date.parse(response.expires_at))
    && typeof response.resend_available_at === "string"
    && Number.isFinite(Date.parse(response.resend_available_at))
    && typeof response.masked_email === "string",
  );
}

function mapMfaChallenge(response: LoginMfaChallengeResponse): LoginMfaChallenge {
  return {
    mfaRequired: true,
    challengeId: response.challenge_id,
    expiresAt: response.expires_at,
    resendAvailableAt: response.resend_available_at,
  };
}

function mapEmailVerificationChallenge(
  response: EmailVerificationChallengeResponse,
): EmailVerificationChallenge {
  return {
    emailVerificationRequired: true,
    challengeId: response.challenge_id,
    expiresAt: response.expires_at,
    resendAvailableAt: response.resend_available_at,
    maskedEmail: response.masked_email,
  };
}

export async function loginWithPassword(
  email: string,
  password: string,
): Promise<LoginChallenge> {
  const response = await api.post<PasswordLoginResponse>(
    "/auth/login/",
    { email, password },
    { authenticated: false, retryAfterRefresh: false },
  );
  if (isMfaChallengeResponse(response)) {
    return mapMfaChallenge(response);
  }
  if (isEmailVerificationChallengeResponse(response)) {
    return mapEmailVerificationChallenge(response);
  }
  throw new ApiError("The server returned an invalid login challenge.", {
    code: "INVALID_MFA_CHALLENGE_RESPONSE",
  });
}

export async function resendLoginMfa(challengeId: string): Promise<LoginMfaChallenge> {
  const response = await api.post<LoginMfaChallengeResponse>(
    "/auth/login/resend/",
    { challenge_id: challengeId },
    { authenticated: false, retryAfterRefresh: false },
  );
  if (!isMfaChallengeResponse(response) || response.challenge_id !== challengeId) {
    throw new ApiError("The server returned an invalid login challenge.", {
      code: "INVALID_MFA_CHALLENGE_RESPONSE",
    });
  }
  return mapMfaChallenge(response);
}

export async function resendEmailVerification(
  challengeId: string,
): Promise<EmailVerificationChallenge> {
  const response = await api.post<EmailVerificationChallengeResponse>(
    "/auth/email-verification/resend/",
    { challenge_id: challengeId },
    { authenticated: false, retryAfterRefresh: false },
  );
  if (
    !isEmailVerificationChallengeResponse(response)
    || response.challenge_id !== challengeId
  ) {
    throw new ApiError("The server returned an invalid email verification challenge.", {
      code: "INVALID_EMAIL_VERIFICATION_RESPONSE",
    });
  }
  return mapEmailVerificationChallenge(response);
}

export async function verifyEmailOwnership(
  challengeId: string,
  otp: string,
): Promise<void> {
  const response = await api.post<{ verified: boolean }>(
    "/auth/email-verification/verify/",
    { challenge_id: challengeId, otp },
    { authenticated: false, retryAfterRefresh: false },
  );
  if (
    typeof response !== "object"
    || response === null
    || response.verified !== true
    || "access" in response
    || "refresh" in response
  ) {
    throw new ApiError("The server returned an invalid email verification response.", {
      code: "INVALID_EMAIL_VERIFICATION_RESPONSE",
    });
  }
}

export async function verifyLoginMfa(
  challengeId: string,
  otp: string,
): Promise<AuthUser> {
  const response = await api.post<AuthenticatedSessionResponse>(
    "/auth/login/verify/",
    { challenge_id: challengeId, otp },
    { authenticated: false, retryAfterRefresh: false },
  );
  try {
    validateTokenPair(response);
    authTokenStore.setTokens(response.access, response.refresh);
    return await getCurrentUser();
  } catch (error) {
    authTokenStore.clearTokens();
    // The code WAS accepted: a refusal from here on is about the account request. Without this, the login screen would read its
    // HTTP status as a wrong or expired code.
    if (error instanceof ApiError && error.status !== undefined) {
      throw new ApiError("Your code was accepted, but your account could not be opened. Please log in again.", { code: "ACCOUNT_CHECK_FAILED" });
    }
    throw error;
  }
}

export async function getCurrentUser(): Promise<AuthUser> {
  const response = await api.get<AuthUserResponse>("/auth/me/");
  return mapAuthUser(response);
}

export async function refreshAuthSession(): Promise<AuthUser> {
  await api.refreshTokens();
  return getCurrentUser();
}

export async function logoutFromServer(): Promise<void> {
  if (!authTokenStore.getRefreshToken()) return;
  await api.refreshTokens();
  const refresh = authTokenStore.getRefreshToken();
  if (!refresh) {
    throw new ApiError("The session could not be revoked. Please log in again.", {
      code: "REFRESH_TOKEN_MISSING",
    });
  }
  await api.post<void>("/auth/logout/", { refresh }, { retryAfterRefresh: false });
}

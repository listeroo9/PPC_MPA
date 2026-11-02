import { api } from "./client.ts";
import { ApiError } from "./errors.ts";
import { authTokenStore } from "./tokenStore.ts";
import type { AuthUser, AuthUserResponse, TokenPairResponse } from "./types.ts";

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
  };
}

function validateTokenPair(pair: TokenPairResponse): void {
  if (!pair || typeof pair.access !== "string" || typeof pair.refresh !== "string") {
    throw new ApiError("The server returned an invalid login response.", {
      code: "INVALID_TOKEN_RESPONSE",
    });
  }
}

export async function loginWithPassword(email: string, password: string): Promise<AuthUser> {
  const pair = await api.post<TokenPairResponse | { challenge_id: string; message?: string }>(
    "/auth/login/",
    { email, password },
    { authenticated: false, retryAfterRefresh: false },
  );
  try {
    if (
      pair && typeof pair === "object" && "challenge_id" in pair
      && typeof pair.challenge_id === "string"
    ) {
      throw new ApiError("Multi-factor verification is required before this account can sign in.", {
        code: "MFA_REQUIRED",
        status: 401,
      });
    }
    validateTokenPair(pair as TokenPairResponse);
    authTokenStore.setTokens(pair.access, pair.refresh);
    return await getCurrentUser();
  } catch (error) {
    authTokenStore.clearTokens();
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
    throw new ApiError("The session could not be revoked. Please sign in again.", {
      code: "REFRESH_TOKEN_MISSING",
    });
  }
  await api.post<void>("/auth/logout/", { refresh }, { retryAfterRefresh: false });
}

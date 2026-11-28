import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { api, isTemporaryApiFailure } from "../api/client";
import {
  getCurrentUser,
  loginWithPassword,
  logoutFromServer,
  resendEmailVerification,
  resendLoginMfa,
  refreshAuthSession,
  verifyEmailOwnership,
  verifyLoginMfa,
} from "../api/auth";
import { ApiError } from "../api/errors";
import { authTokenStore } from "../api/tokenStore";
import type {
  AuthorityState,
  AuthUser,
  EmailVerificationChallenge,
  LoginChallenge,
  LoginMfaChallenge,
} from "../api/types";
import { hasRolePermission } from "../lib/authorization";
import { nextSessionRestoreDelayMs, serverRequestedWaitMs } from "../lib/sessionRestore";

export type UserRole = "admin" | "staff";
export type UserStatus = "active" | "inactive" | "suspended";

export interface User {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  avatar?: string;
  status: UserStatus;
  mustChangePassword: boolean;
  /** Protected Authority: "pending" means an enrollment is waiting for this Admin to finish. */
  authority?: AuthorityState;
}

/**
 * Restoring the saved session on page load. `unavailable`: the server could not be reached (or was failing/throttling) so the
 * saved session is KEPT and retried (lib/sessionRestore.ts); `isLoading` stays true until the account is verified, so no
 * protected screen renders in the meantime.
 */
export type SessionRestoreState =
  | { phase: "idle" }
  | { phase: "checking" }
  | {
    phase: "unavailable";
    reason: "unreachable" | "busy";
    /** An attempt is in flight. */
    retrying: boolean;
    /** When the next automatic (or deferred manual) attempt starts; null once automatic retries are exhausted. */
    nextRetryAt: number | null;
  };

const RESTORE_IDLE: SessionRestoreState = { phase: "idle" };
const RESTORE_CHECKING: SessionRestoreState = { phase: "checking" };

interface AuthContextType {
  user: User | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  sessionExpired: boolean;
  sessionRestore: SessionRestoreState;
  /** Try the session restore again now (or as soon as a server-requested wait ends). No-op unless it is unavailable. */
  retrySessionRestore: () => void;
  isAdmin: boolean;
  isStaff: boolean;
  login: (email: string, password: string) => Promise<LoginChallenge>;
  resendLoginMfa: (challengeId: string) => Promise<LoginMfaChallenge>;
  resendEmailVerification: (challengeId: string) => Promise<EmailVerificationChallenge>;
  verifyEmailOwnership: (challengeId: string, otp: string) => Promise<void>;
  verifyLoginMfa: (challengeId: string, otp: string) => Promise<AuthUser>;
  logout: (reason?: string) => Promise<void>;
  setCurrentUser: (authUser: AuthUser) => void;
  clearLocalSession: () => void;
  hasPermission: (requiredRole: UserRole) => boolean;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);
const LEGACY_AUTH_USER_KEY = "mpa_user";
const LEGACY_USER_DIRECTORY_KEY = "mpa_user_directory";

function toUser(authUser: AuthUser): User {
  return {
    id: authUser.id,
    email: authUser.email,
    name: authUser.name,
    role: authUser.role,
    status: authUser.status,
    mustChangePassword: authUser.mustChangePassword,
    authority: authUser.authority ?? "none",
  };
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [sessionExpired, setSessionExpired] = useState(false);
  const [sessionRestore, setSessionRestore] = useState<SessionRestoreState>(
    () => (authTokenStore.getRefreshToken() ? RESTORE_CHECKING : RESTORE_IDLE),
  );
  const restoreControls = useRef<{ retry: () => void; stop: () => void } | null>(null);
  const userRef = useRef<User | null>(null);

  const commitUser = useCallback((nextUser: User | null) => {
    userRef.current = nextUser;
    setUser(nextUser);
  }, []);

  // The session ended: refused here, or ended/replaced by another tab (logout, revocation, another account's login). A pending
  // restore is abandoned too, so a tab never keeps retrying (or later resumes) a login that is gone.
  const handleSessionExpired = useCallback(() => {
    restoreControls.current?.stop();
    setSessionRestore(RESTORE_IDLE);
    setIsLoading(false);
    commitUser(null);
    setSessionExpired(true);
  }, [commitUser]);

  useEffect(() => {
    api.setSessionExpiredHandler(handleSessionExpired);
    return () => api.setSessionExpiredHandler(undefined);
  }, [handleSessionExpired]);

  useEffect(() => {
    localStorage.removeItem(LEGACY_AUTH_USER_KEY);
    localStorage.removeItem(LEGACY_USER_DIRECTORY_KEY);
    if (!authTokenStore.getRefreshToken()) {
      setSessionRestore(RESTORE_IDLE);
      setIsLoading(false);
      return;
    }

    let active = true;
    let inFlight = false;
    let failures = 0;
    let notBefore = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const clearTimer = () => {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
    };
    function stop() {
      active = false;
      clearTimer();
      window.removeEventListener("online", retryNow);
      restoreControls.current = null;
    }
    // Restored: the verified account. Refused for good: the saved session is cleared, exactly as before.
    const settle = (authUser: AuthUser | null) => {
      stop();
      if (authUser) {
        commitUser(toUser(authUser));
        setSessionExpired(false);
      } else {
        authTokenStore.clearTokens();
        commitUser(null);
        setSessionExpired(true);
      }
      setSessionRestore(RESTORE_IDLE);
      setIsLoading(false);
    };
    function attempt() {
      if (!active || inFlight) return;
      clearTimer();
      inFlight = true;
      if (failures > 0) {
        setSessionRestore((current) => (current.phase === "unavailable" ? { ...current, retrying: true, nextRetryAt: null } : current));
      }
      // Once a refresh has succeeded its rotated refresh token and access token are kept, so a retry repeats only the account
      // check: one restore never rotates the refresh token twice.
      const restore = authTokenStore.getAccessToken() ? getCurrentUser() : refreshAuthSession();
      restore.then(
        (authUser) => {
          if (active) settle(authUser);
        },
        (error: unknown) => {
          if (!active) return;
          inFlight = false;
          // Only a temporary failure (no connection, 5xx, 429) keeps the session; anything else (refused refresh, revoked
          // session, inactive account, unsupported role, malformed response) ends it.
          if (!isTemporaryApiFailure(error) || !authTokenStore.getRefreshToken()) {
            settle(null);
            return;
          }
          failures += 1;
          notBefore = Date.now() + serverRequestedWaitMs(error.retryAfterSeconds);
          const delay = nextSessionRestoreDelayMs(failures, error.retryAfterSeconds);
          if (delay !== null) timer = setTimeout(attempt, delay);
          setSessionRestore({
            phase: "unavailable",
            reason: error.status === 429 ? "busy" : "unreachable",
            retrying: false,
            nextRetryAt: delay === null ? null : Date.now() + delay,
          });
        },
      );
    }
    // Try again / back online: now, or when a server-requested wait ends (never earlier).
    function retryNow() {
      if (!active || inFlight || failures === 0) return;
      const wait = notBefore - Date.now();
      if (wait <= 0) {
        attempt();
        return;
      }
      clearTimer();
      timer = setTimeout(attempt, wait);
      setSessionRestore((current) => (current.phase === "unavailable" ? { ...current, nextRetryAt: notBefore } : current));
    }

    restoreControls.current = { retry: retryNow, stop };
    window.addEventListener("online", retryNow);
    setSessionRestore(RESTORE_CHECKING);
    attempt();
    return stop;
  }, [commitUser]);

  /** Abandon a pending restore (a new sign-in or a local sign-out supersedes it). */
  const endSessionRestore = () => {
    restoreControls.current?.stop();
    setSessionRestore(RESTORE_IDLE);
    setIsLoading(false);
  };

  const login = async (email: string, password: string): Promise<LoginChallenge> => {
    try {
      const challenge = await loginWithPassword(email, password);
      endSessionRestore();
      authTokenStore.clearTokens();
      commitUser(null);
      setSessionExpired(false);
      return challenge;
    } catch (error) {
      throw error instanceof ApiError ? error : new ApiError("Unable to log in.", { code: "LOGIN_FAILED" });
    }
  };

  const completeMfaLogin = async (challengeId: string, otp: string): Promise<AuthUser> => {
    try {
      const authUser = await verifyLoginMfa(challengeId, otp);
      commitUser(toUser(authUser));
      setSessionExpired(false);
      return authUser;
    } catch (error) {
      throw error instanceof ApiError
        ? error
        : new ApiError("Unable to verify the login code.", { code: "MFA_VERIFY_FAILED" });
    }
  };

  const resendMfaCode = async (challengeId: string): Promise<LoginMfaChallenge> => {
    try {
      return await resendLoginMfa(challengeId);
    } catch (error) {
      throw error instanceof ApiError
        ? error
        : new ApiError("We couldn't send a new code right now. Please try again.", {
          code: "MFA_RESEND_FAILED",
        });
    }
  };

  const resendEmailVerificationCode = async (
    challengeId: string,
  ): Promise<EmailVerificationChallenge> => {
    try {
      return await resendEmailVerification(challengeId);
    } catch (error) {
      throw error instanceof ApiError
        ? error
        : new ApiError("We couldn't send a verification code right now. Please try again.", {
          code: "EMAIL_VERIFICATION_RESEND_FAILED",
        });
    }
  };

  const completeEmailVerification = async (
    challengeId: string,
    otp: string,
  ): Promise<void> => {
    try {
      await verifyEmailOwnership(challengeId, otp);
    } catch (error) {
      throw error instanceof ApiError
        ? error
        : new ApiError("Unable to verify the email address.", {
          code: "EMAIL_VERIFICATION_FAILED",
        });
    }
  };

  const logout = async (): Promise<void> => {
    let logoutError: unknown;
    try {
      await logoutFromServer();
    } catch (error) {
      logoutError = error;
    } finally {
      authTokenStore.clearTokens();
      commitUser(null);
      setSessionExpired(false);
    }
    if (logoutError) throw logoutError;
  };

  const setCurrentUser = useCallback(
    (authUser: AuthUser) => commitUser(toUser(authUser)),
    [commitUser],
  );

  const clearLocalSession = (): void => {
    endSessionRestore();
    authTokenStore.clearTokens();
    commitUser(null);
    setSessionExpired(false);
  };

  const hasPermission = (requiredRole: UserRole): boolean => {
    return hasRolePermission(user?.role, requiredRole);
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        isAuthenticated: Boolean(user),
        isLoading,
        sessionExpired,
        sessionRestore,
        retrySessionRestore: () => restoreControls.current?.retry(),
        isAdmin: user?.role === "admin",
        isStaff: user?.role === "staff",
        login,
        resendLoginMfa: resendMfaCode,
        resendEmailVerification: resendEmailVerificationCode,
        verifyEmailOwnership: completeEmailVerification,
        verifyLoginMfa: completeMfaLogin,
        logout,
        setCurrentUser,
        clearLocalSession,
        hasPermission,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
}

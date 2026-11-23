import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { api } from "../api/client";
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

interface AuthContextType {
  user: User | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  sessionExpired: boolean;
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
  const userRef = useRef<User | null>(null);

  const commitUser = useCallback((nextUser: User | null) => {
    userRef.current = nextUser;
    setUser(nextUser);
  }, []);

  const handleSessionExpired = useCallback(() => {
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
      setIsLoading(false);
      return;
    }

    let active = true;
    refreshAuthSession()
      .then((authUser) => {
        if (!active) return;
        commitUser(toUser(authUser));
        setSessionExpired(false);
      })
      .catch(() => {
        authTokenStore.clearTokens();
        if (active) {
          commitUser(null);
          setSessionExpired(true);
        }
      })
      .finally(() => {
        if (active) setIsLoading(false);
      });

    return () => {
      active = false;
    };
  }, [commitUser]);

  const login = async (email: string, password: string): Promise<LoginChallenge> => {
    try {
      const challenge = await loginWithPassword(email, password);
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

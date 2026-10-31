import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import { loginWithPassword, logoutFromServer, refreshAuthSession } from "../api/auth";
import { ApiError } from "../api/errors";
import { authTokenStore } from "../api/tokenStore";
import type { AuthUser } from "../api/types";
import { logAuditEvent } from "../services/auditLogger";
import { hasRolePermission } from "../lib/authorization";

export type UserRole = "admin" | "staff";
export type UserStatus = "Active" | "Inactive";

export interface User {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  avatar?: string;
  status?: UserStatus;
}

interface AuthContextType {
  user: User | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  sessionExpired: boolean;
  isAdmin: boolean;
  isStaff: boolean;
  login: (email: string, password: string) => Promise<void>;
  logout: (reason?: string) => Promise<void>;
  managedUsers: User[];
  createManagedUser: (user: User) => void;
  updateManagedUser: (id: string, updates: Partial<Pick<User, "name" | "role" | "status">>) => void;
  setManagedUserStatus: (id: string, status: UserStatus) => void;
  hasPermission: (requiredRole: UserRole) => boolean;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);
export const USER_DIRECTORY_STORAGE_KEY = "mpa_user_directory";
const LEGACY_AUTH_USER_KEY = "mpa_user";

function toUser(authUser: AuthUser): User {
  return {
    id: authUser.id,
    email: authUser.email,
    name: authUser.name,
    role: authUser.role,
    status: authUser.status === "active" ? "Active" : "Inactive",
  };
}

function loadManagedUsers(): User[] {
  try {
    const stored = localStorage.getItem(USER_DIRECTORY_STORAGE_KEY);
    if (!stored) return [];
    const parsed: unknown = JSON.parse(stored);
    return Array.isArray(parsed) ? parsed as User[] : [];
  } catch {
    return [];
  }
}

function saveManagedUsers(users: User[]): void {
  localStorage.setItem(USER_DIRECTORY_STORAGE_KEY, JSON.stringify(users));
  window.dispatchEvent(new Event("user-directory-updated"));
}

function auditAuthentication(user: User, action: "User Login" | "Logout" | "Session Expiration", details: string): void {
  logAuditEvent({
    user: user.email,
    role: user.role,
    action,
    target: user.email,
    details,
    status: "Success",
    module: "Authentication",
  });
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [sessionExpired, setSessionExpired] = useState(false);
  const [managedUsers, setManagedUsers] = useState<User[]>(loadManagedUsers);
  const userRef = useRef<User | null>(null);

  const commitUser = useCallback((nextUser: User | null) => {
    userRef.current = nextUser;
    setUser(nextUser);
  }, []);

  const handleSessionExpired = useCallback(() => {
    const currentUser = userRef.current;
    commitUser(null);
    setSessionExpired(true);
    if (currentUser) auditAuthentication(currentUser, "Session Expiration", "Backend session expired.");
  }, [commitUser]);

  useEffect(() => {
    api.setSessionExpiredHandler(handleSessionExpired);
    return () => api.setSessionExpiredHandler(undefined);
  }, [handleSessionExpired]);

  useEffect(() => {
    localStorage.removeItem(LEGACY_AUTH_USER_KEY);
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

  const login = async (email: string, password: string): Promise<void> => {
    try {
      const authUser = await loginWithPassword(email, password);
      const authenticatedUser = toUser(authUser);
      commitUser(authenticatedUser);
      setSessionExpired(false);
      auditAuthentication(authenticatedUser, "User Login", "Backend authentication succeeded.");
    } catch (error) {
      const apiError = error instanceof ApiError ? error : new ApiError("Unable to sign in.", { code: "LOGIN_FAILED" });
      logAuditEvent({
        user: email || "unknown",
        action: "Failed Login Attempt",
        target: "Login Attempt",
        details: apiError.message,
        status: "Failed",
        module: "Authentication",
      });
      throw apiError;
    }
  };

  const logout = async (reason?: string): Promise<void> => {
    const currentUser = userRef.current;
    let logoutError: unknown;
    try {
      await logoutFromServer();
    } catch (error) {
      logoutError = error;
    } finally {
      authTokenStore.clearTokens();
      commitUser(null);
      setSessionExpired(false);
      if (currentUser) {
        const action = reason === "session_expired" ? "Session Expiration" : "Logout";
        auditAuthentication(currentUser, action, reason || "User logged out.");
      }
    }
    if (logoutError) throw logoutError;
  };

  const createManagedUser = (newUser: User): void => {
    const nextUsers = [...managedUsers, { ...newUser, status: newUser.status ?? "Active" }];
    setManagedUsers(nextUsers);
    saveManagedUsers(nextUsers);
  };

  const updateManagedUser = (id: string, updates: Partial<Pick<User, "name" | "role" | "status">>): void => {
    const nextUsers = managedUsers.map((candidate) =>
      candidate.id === id ? { ...candidate, ...updates } : candidate,
    );
    setManagedUsers(nextUsers);
    saveManagedUsers(nextUsers);
  };

  const setManagedUserStatus = (id: string, status: UserStatus): void => {
    updateManagedUser(id, { status });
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
        logout,
        managedUsers,
        createManagedUser,
        updateManagedUser,
        setManagedUserStatus,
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

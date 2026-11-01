import { api } from "./client.ts";
import { mapAuthUser } from "./auth.ts";
import type { AuthUser, AuthUserResponse } from "./types.ts";

export type AccountRole = "admin" | "staff";
export type AccountStatus = "active" | "inactive" | "suspended";

export interface ManagedUser {
  userId: string;
  email: string;
  displayName: string;
  role: AccountRole;
  status: AccountStatus;
  lastLoginAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateUserInput {
  displayName: string;
  email: string;
  role: AccountRole;
  initialPassword: string;
  status?: AccountStatus;
}

export interface UpdateUserInput {
  displayName?: string;
  role?: AccountRole;
  status?: AccountStatus;
}

export interface ChangePasswordInput {
  currentPassword: string;
  newPassword: string;
  confirmNewPassword: string;
}

export interface ResetPasswordInput {
  temporaryPassword: string;
  confirmTemporaryPassword: string;
  currentPassword?: string;
  recoveryKey?: string;
}

export interface EmergencyAdminRecoveryInput {
  currentPassword: string;
  recoveryKey: string;
  confirmTarget: boolean;
}

export interface EmergencyAdminRecoveryResult {
  detail: string;
  target: ManagedUser;
  temporary_password: string;
}

export function canEmergencyRecoverAdmin(
  actor: { id: string; role: string } | null,
  target: Pick<ManagedUser, "userId" | "role">,
): boolean {
  return actor?.role === "admin"
    && actor.id !== target.userId
    && target.role === "admin";
}

export async function getMyProfile(): Promise<AuthUser> {
  return mapAuthUser(await api.get<AuthUserResponse>("/auth/me/"));
}

export async function updateMyProfile(displayName: string): Promise<AuthUser> {
  return mapAuthUser(
    await api.patch<AuthUserResponse>("/auth/me/", { display_name: displayName }),
  );
}

export async function changeMyPassword(input: ChangePasswordInput): Promise<AuthUser> {
  return mapAuthUser(
    await api.post<AuthUserResponse>("/auth/change-password/", {
      current_password: input.currentPassword,
      new_password: input.newPassword,
      confirm_new_password: input.confirmNewPassword,
    }),
  );
}

export async function listUsers(ordering = "display_name"): Promise<ManagedUser[]> {
  const response = await api.get<{ results: ManagedUser[] }>(
    `/auth/users/?ordering=${encodeURIComponent(ordering)}`,
  );
  return response.results;
}

export async function getUser(userId: string): Promise<ManagedUser> {
  return api.get<ManagedUser>(`/auth/users/${encodeURIComponent(userId)}/`);
}

export async function createUser(input: CreateUserInput): Promise<ManagedUser> {
  return api.post<ManagedUser>("/auth/users/", {
    display_name: input.displayName,
    email: input.email,
    role: input.role,
    initial_password: input.initialPassword,
    ...(input.status ? { status: input.status } : {}),
  });
}

export async function updateUser(
  userId: string,
  input: UpdateUserInput,
): Promise<ManagedUser> {
  return api.patch<ManagedUser>(`/auth/users/${encodeURIComponent(userId)}/`, {
    ...(input.displayName !== undefined ? { display_name: input.displayName } : {}),
    ...(input.role !== undefined ? { role: input.role } : {}),
    ...(input.status !== undefined ? { status: input.status } : {}),
  });
}

export async function changeUserRole(
  userId: string,
  role: AccountRole,
): Promise<ManagedUser> {
  return updateUser(userId, { role });
}

export async function changeUserStatus(
  userId: string,
  status: AccountStatus,
): Promise<ManagedUser> {
  return updateUser(userId, { status });
}

export async function resetUserPassword(
  userId: string,
  input: ResetPasswordInput,
): Promise<ManagedUser> {
  return api.post<ManagedUser>(
    `/auth/users/${encodeURIComponent(userId)}/reset-password/`,
    {
      temporary_password: input.temporaryPassword,
      confirm_temporary_password: input.confirmTemporaryPassword,
      ...(input.currentPassword !== undefined
        ? { current_password: input.currentPassword }
        : {}),
      ...(input.recoveryKey !== undefined ? { recovery_key: input.recoveryKey } : {}),
    },
  );
}

export async function emergencyRecoverAdmin(
  userId: string,
  input: EmergencyAdminRecoveryInput,
): Promise<EmergencyAdminRecoveryResult> {
  return api.post<EmergencyAdminRecoveryResult>(
    `/auth/users/${encodeURIComponent(userId)}/emergency-recover/`,
    {
      current_password: input.currentPassword,
      recovery_key: input.recoveryKey,
      confirm_target: input.confirmTarget,
    },
  );
}

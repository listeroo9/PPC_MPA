import { api } from "./client.ts";
import { ApiError } from "./errors.ts";
import { mapAuthUser } from "./auth.ts";
import type { AuthUser, AuthUserResponse } from "./types.ts";
import {
  buildListQuery,
  parsePaginatedResult,
  type PaginatedResult,
  type PaginationOptions,
} from "./pagination.ts";

export type AccountRole = "admin" | "staff";
export type AccountStatus = "active" | "inactive" | "suspended";

export interface ManagedUser {
  userId: string;
  email: string;
  displayName: string;
  emailVerified: boolean;
  emailVerifiedAt: string | null;
  role: AccountRole;
  status: AccountStatus;
  lastLoginAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * Protected Authority credentials for Admin-to-Admin operations: the acting holder's own password and a fresh 6-digit authenticator
 * code. Sent only when the dialog asked for them; never stored.
 */
export interface AuthorityCredentials {
  password: string;
  code: string;
}

function authorityBody(authority?: AuthorityCredentials) {
  return authority ? { authority_password: authority.password, authority_code: authority.code } : {};
}

export interface CreateUserInput {
  displayName: string;
  email: string;
  role: AccountRole;
  initialPassword: string;
  status?: AccountStatus;
  /** required by the backend when creating an Admin */
  authority?: AuthorityCredentials;
}

export interface UpdateUserInput {
  displayName?: string;
  email?: string;
  role?: AccountRole;
  status?: AccountStatus;
  /** required by the backend for protected changes to an Admin (role, status, email, promotion) */
  authority?: AuthorityCredentials;
}

export interface ChangePasswordInput {
  currentPassword: string;
  newPassword: string;
  confirmNewPassword: string;
}

export interface ResetPasswordInput {
  temporaryPassword: string;
  confirmTemporaryPassword: string;
  /** required by the backend when the target is another Admin */
  authority?: AuthorityCredentials;
}

export interface EmergencyAdminRecoveryInput {
  currentPassword: string;
  recoveryKey: string;
  confirmTarget: boolean;
  /** 6-digit authenticator code of the acting Protected Authority holder (the current password above doubles as the authority password) */
  authorityCode?: string;
}

export interface DeleteUserInput {
  /** the acting Admin's own password (also the Protected Authority password when the target is an Admin) */
  currentPassword: string;
  /** the 6-digit authenticator code; required by the backend when the target is another Admin */
  authorityCode?: string;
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

export interface UserListOptions extends PaginationOptions {
  ordering?: string;
  search?: string;
  role?: AccountRole;
  status?: AccountStatus;
  /** Cancels the request (a superseded page or filter). */
  signal?: AbortSignal;
}

function parseManagedUser(value: unknown): ManagedUser {
  if (
    typeof value !== "object"
    || value === null
    || Array.isArray(value)
    || !("userId" in value)
    || typeof value.userId !== "string"
    || !("email" in value)
    || typeof value.email !== "string"
    || !("emailVerified" in value)
    || typeof value.emailVerified !== "boolean"
    || !("emailVerifiedAt" in value)
    || !(typeof value.emailVerifiedAt === "string" || value.emailVerifiedAt === null)
    || !("displayName" in value)
    || typeof value.displayName !== "string"
    || !("role" in value)
    || (value.role !== "admin" && value.role !== "staff")
    || !("status" in value)
    || !["active", "inactive", "suspended"].includes(String(value.status))
    || !("lastLoginAt" in value)
    || !(typeof value.lastLoginAt === "string" || value.lastLoginAt === null)
    || !("createdAt" in value)
    || typeof value.createdAt !== "string"
    || !("updatedAt" in value)
    || typeof value.updatedAt !== "string"
  ) {
    throw new ApiError("The server returned an invalid user list.", {
      code: "INVALID_USER_LIST",
    });
  }
  return value as ManagedUser;
}

export async function listUsers(
  options: UserListOptions = {},
): Promise<PaginatedResult<ManagedUser>> {
  const query = buildListQuery({
    page: options.page,
    page_size: options.pageSize,
    ordering: options.ordering || "display_name",
    search: options.search,
    role: options.role,
    status: options.status,
  });
  const response = await api.get<unknown>(`/auth/users/${query}`, { signal: options.signal });
  return parsePaginatedResult(
    response,
    parseManagedUser,
    "The server returned an invalid user list.",
    "INVALID_USER_LIST",
  );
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
    ...authorityBody(input.authority),
  });
}

export async function updateUser(
  userId: string,
  input: UpdateUserInput,
): Promise<ManagedUser> {
  return api.patch<ManagedUser>(`/auth/users/${encodeURIComponent(userId)}/`, {
    ...(input.displayName !== undefined ? { display_name: input.displayName } : {}),
    ...(input.email !== undefined ? { email: input.email } : {}),
    ...(input.role !== undefined ? { role: input.role } : {}),
    ...(input.status !== undefined ? { status: input.status } : {}),
    ...authorityBody(input.authority),
  });
}

export async function permanentlyDeleteUser(
  userId: string,
  input: DeleteUserInput,
): Promise<void> {
  await api.delete<void>(
    `/auth/users/${encodeURIComponent(userId)}/`,
    {
      current_password: input.currentPassword,
      ...(input.authorityCode ? { authority_code: input.authorityCode } : {}),
    },
  );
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
      ...authorityBody(input.authority),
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
      ...(input.authorityCode ? { authority_code: input.authorityCode } : {}),
    },
  );
}

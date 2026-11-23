import { ApiError, getApiErrorMessage } from "../api/errors.ts";

/**
 * Protected Authority for Admin-to-Admin account operations. The backend is the authority: these helpers only mirror its
 * classification (`update_scope`, `create_scope`, and the reset/delete rules in apps/identity/authority_authorization.py and
 * account_views.py) so the dialog can ask for the password and authenticator code up front instead of failing first.
 * If this ever disagrees with the backend, the backend's answer (a 403) still wins and is shown clearly.
 */

export type ManagedRole = "admin" | "staff";
export type ManagedStatus = "active" | "inactive" | "suspended";

export interface AuthorityTarget {
  userId: string;
  email: string;
  role: ManagedRole;
  status: ManagedStatus;
}

const normalizeEmail = (value: string) => value.trim().toLowerCase();

/** Creating an Admin needs authority; creating Staff does not. */
export function createNeedsAuthority(role: ManagedRole): boolean {
  return role === "admin";
}

/**
 * Editing needs authority when it changes an Admin-involving email, an Admin/Staff role (promote or demote), or an Admin's status,
 * on someone else's account. Your own account is refused or self-service on the backend and never asks for a code.
 */
export function updateNeedsAuthority(
  target: AuthorityTarget,
  requested: { email: string; role: ManagedRole; status: ManagedStatus },
  actorId: string | undefined,
): boolean {
  if (target.userId === actorId) return false;
  const adminInvolved = target.role === "admin" || requested.role === "admin";
  if (adminInvolved && normalizeEmail(requested.email) !== normalizeEmail(target.email)) return true;
  if (requested.role !== target.role && adminInvolved) return true;
  return target.role === "admin" && requested.status !== target.status;
}

/** Resetting another Admin's password, or permanently deleting another Admin. Staff targets keep their existing rules. */
export function adminTargetNeedsAuthority(target: Pick<AuthorityTarget, "userId" | "role">, actorId: string | undefined): boolean {
  return target.role === "admin" && target.userId !== actorId;
}

export const AUTHORITY_CODE_PATTERN = /^\d{6}$/;

export function isAuthorityCode(value: string): boolean {
  return AUTHORITY_CODE_PATTERN.test(value.trim());
}

function backendCode(error: ApiError): string | undefined {
  const details = error.details;
  return details && typeof details === "object" && "code" in details && typeof details.code === "string" ? details.code : undefined;
}

/** Plain-language message for a failed account operation; Protected Authority refusals explain what to do next. */
export function accountOperationMessage(error: unknown): string {
  if (error instanceof ApiError && error.status === 403) {
    const code = backendCode(error);
    if (code === "protected_authority_verification_failed") {
      return "Your password or authenticator code wasn't accepted. Enter the 6 digits your authenticator app shows now (if you just used a code, wait for a new one). After several wrong tries, Protected Authority locks for a while.";
    }
    if (code === "protected_authority_required") {
      return "This change needs Protected Authority approval, and your account can't give it right now. Ask a Protected Authority holder to do it, or contact the system owner.";
    }
  }
  return getApiErrorMessage(error);
}

/**
 * Emergency recovery: the backend answers "Emergency recovery is unavailable." (HTTP 400) when no usable recovery key is configured
 * (or its hash is invalid). Say so plainly instead of leaving the Admin guessing; everything else uses the normal messages.
 */
export function emergencyRecoveryMessage(error: unknown): string {
  if (error instanceof ApiError && error.status === 400 && error.message === "Emergency recovery is unavailable.") {
    return "Emergency recovery isn't set up on this system: no usable recovery key is configured. Contact the system owner; nothing was changed.";
  }
  return accountOperationMessage(error);
}

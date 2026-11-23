import { api } from "./client.ts";
import { ApiError } from "./errors.ts";

/**
 * Protected Authority enrollment (the signed-in Admin enrolling their OWN authenticator). Nothing here is cached or stored:
 * the provisioning secret exists only in the value this module returns to the screen that shows it once.
 */

export interface EnrollmentStatus {
  pending: boolean;
  deadline: string | null;
}

export interface EnrollmentCodeRequest {
  challengeId: string;
  expiresAt: string;
  resendAvailableAt: string;
}

export interface EnrollmentProvisioning {
  secret: string;
  otpauthUri: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function invalid(code: string): ApiError {
  return new ApiError("The server returned an unexpected enrollment response.", { code });
}

export async function getEnrollmentStatus(signal?: AbortSignal): Promise<EnrollmentStatus> {
  const response = await api.get<unknown>("/auth/authority/enrollment/", { signal });
  if (!isRecord(response) || typeof response.pending !== "boolean") throw invalid("INVALID_ENROLLMENT_STATUS");
  return { pending: response.pending, deadline: typeof response.deadline === "string" ? response.deadline : null };
}

/** Step 1: password verified, then an enrollment-specific code is emailed to the account. */
export async function requestEnrollmentCode(currentPassword: string): Promise<EnrollmentCodeRequest> {
  const response = await api.post<unknown>("/auth/authority/enrollment/challenge/", { current_password: currentPassword });
  if (
    !isRecord(response)
    || typeof response.challengeId !== "string"
    || typeof response.expiresAt !== "string"
    || typeof response.resendAvailableAt !== "string"
  ) throw invalid("INVALID_ENROLLMENT_CHALLENGE");
  return { challengeId: response.challengeId, expiresAt: response.expiresAt, resendAvailableAt: response.resendAvailableAt };
}

/** Step 2: the emailed code is checked and the authenticator secret is returned ONCE. */
export async function beginEnrollment(input: { currentPassword: string; challengeId: string; emailCode: string }): Promise<EnrollmentProvisioning> {
  const response = await api.post<unknown>("/auth/authority/enrollment/begin/", {
    current_password: input.currentPassword,
    challenge_id: input.challengeId,
    email_code: input.emailCode,
  });
  if (!isRecord(response) || typeof response.secret !== "string" || typeof response.otpauthUri !== "string") {
    throw invalid("INVALID_ENROLLMENT_PROVISIONING");
  }
  return { secret: response.secret, otpauthUri: response.otpauthUri };
}

/** Step 3: a code from the authenticator app proves it is set up; the assignment becomes active. */
export async function confirmEnrollment(input: { currentPassword: string; authenticatorCode: string }): Promise<void> {
  const response = await api.post<unknown>("/auth/authority/enrollment/confirm/", {
    current_password: input.currentPassword,
    authenticator_code: input.authenticatorCode,
  });
  if (!isRecord(response) || response.active !== true) throw invalid("INVALID_ENROLLMENT_CONFIRMATION");
}

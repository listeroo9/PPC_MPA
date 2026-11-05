export class ApiError extends Error {
  readonly status?: number;
  readonly code: string;
  readonly details?: unknown;
  readonly retryAfterSeconds?: number;

  constructor(message: string, options: {
    status?: number;
    code?: string;
    details?: unknown;
    retryAfterSeconds?: number;
  } = {}) {
    super(message);
    this.name = "ApiError";
    this.status = options.status;
    this.code = options.code || "API_ERROR";
    this.details = options.details;
    this.retryAfterSeconds = options.retryAfterSeconds;
  }
}

export function getApiErrorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  return "Something went wrong. Please try again.";
}

function parseRetryAfter(value?: string | null): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, Math.ceil(seconds));
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp)
    ? Math.max(0, Math.ceil((timestamp - Date.now()) / 1000))
    : undefined;
}

export function apiErrorFromResponse(
  status: number,
  body: unknown,
  retryAfter?: string | null,
): ApiError {
  const retryAfterSeconds = parseRetryAfter(retryAfter);
  if (body && typeof body === "object" && "detail" in body && typeof body.detail === "string") {
    return new ApiError(body.detail, {
      status,
      code: `HTTP_${status}`,
      details: body,
      retryAfterSeconds,
    });
  }
  if (
    status === 400
    && body
    && typeof body === "object"
    && "geometry" in body
    && Array.isArray(body.geometry)
  ) {
    const complexityMessage = body.geometry.find(
      (message: unknown) => typeof message === "string" && message.includes("Boundary is too complex."),
    );
    if (typeof complexityMessage === "string") {
      return new ApiError(complexityMessage, {
        status,
        code: `HTTP_${status}`,
        details: body,
        retryAfterSeconds,
      });
    }
  }
  const message = status === 401
    ? "Your session is no longer valid. Please sign in again."
    : status === 403
      ? "You do not have permission to perform this action."
      : status >= 500
        ? `The server returned an error (HTTP ${status}). Please try again later.`
        : `The request could not be completed (HTTP ${status}). Check the information and try again.`;
  return new ApiError(message, {
    status,
    code: `HTTP_${status}`,
    details: body,
    retryAfterSeconds,
  });
}

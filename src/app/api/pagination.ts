import { ApiError } from "./errors.ts";

export interface PaginatedResult<T> {
  count: number;
  next: string | null;
  previous: string | null;
  results: T[];
}

export interface PaginationOptions {
  page?: number;
  pageSize?: number;
}

export function buildListQuery(
  values: Record<string, string | number | undefined>,
): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined && String(value).trim() !== "") {
      params.set(key, String(value));
    }
  }
  const query = params.toString();
  return query ? `?${query}` : "";
}

export function parsePaginatedResult<T>(
  value: unknown,
  parseItem: (item: unknown) => T,
  errorMessage: string,
  errorCode: string,
): PaginatedResult<T> {
  if (
    typeof value !== "object"
    || value === null
    || Array.isArray(value)
    || !("count" in value)
    || typeof value.count !== "number"
    || !Number.isInteger(value.count)
    || value.count < 0
    || !("next" in value)
    || !(value.next === null || typeof value.next === "string")
    || !("previous" in value)
    || !(value.previous === null || typeof value.previous === "string")
    || !("results" in value)
    || !Array.isArray(value.results)
  ) {
    throw new ApiError(errorMessage, { code: errorCode });
  }
  return {
    count: value.count,
    next: value.next,
    previous: value.previous,
    results: value.results.map(parseItem),
  };
}

export async function collectAllPages<T>(
  fetchPage: (page: number) => Promise<PaginatedResult<T>>,
): Promise<T[]> {
  const allResults: T[] = [];
  let page = 1;
  let response: PaginatedResult<T>;
  do {
    response = await fetchPage(page);
    allResults.push(...response.results);
    page += 1;
  } while (response.next !== null);
  return allResults;
}

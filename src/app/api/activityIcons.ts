import type { OrdinanceIconCategory } from "../lib/ordinanceIconValidation.ts";
import { customIconId } from "../lib/activityIconKeys.ts";
import { api } from "./client.ts";
import { ApiError } from "./errors.ts";

export interface ActivityIconDto {
  id: string;
  iconKey: string;
  name: string;
  category: OrdinanceIconCategory;
  isActive: boolean;
}

export interface ActivityIconUsage {
  rules: number;
  pendingProposals: number;
}

function invalid(): never {
  throw new ApiError("The server returned an invalid icon response.", { code: "INVALID_ACTIVITY_ICON" });
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : invalid();
}

function mapIcon(value: unknown): ActivityIconDto {
  const dto = record(value);
  if (typeof dto.id !== "string" || typeof dto.icon_key !== "string" || customIconId(dto.icon_key) !== dto.id) invalid();
  if (typeof dto.name !== "string" || typeof dto.is_active !== "boolean") invalid();
  if (dto.category !== "allowed" && dto.category !== "prohibited") invalid();
  return { id: dto.id as string, iconKey: dto.icon_key as string, name: dto.name as string, category: dto.category as OrdinanceIconCategory, isActive: dto.is_active as boolean };
}

const path = (id: string, action = "") => `/activity-icons/${encodeURIComponent(id)}/${action ? `${action}/` : ""}`;

export async function listActivityIcons(): Promise<ActivityIconDto[]> {
  const { results } = record(await api.get<unknown>("/activity-icons/"));
  return Array.isArray(results) ? results.map(mapIcon) : invalid();
}

export async function createActivityIcon(input: { name: string; category: OrdinanceIconCategory; imageBase64: string }): Promise<ActivityIconDto> {
  return mapIcon(await api.post<unknown>("/activity-icons/", { name: input.name, category: input.category, image_base64: input.imageBase64 }));
}

export async function updateActivityIcon(id: string, changes: { name?: string; category?: OrdinanceIconCategory }): Promise<ActivityIconDto> {
  return mapIcon(await api.patch<unknown>(path(id), changes));
}

export async function setActivityIconActive(id: string, active: boolean): Promise<ActivityIconDto> {
  return mapIcon(await api.post<unknown>(path(id, active ? "restore" : "archive"), {}));
}

export async function deleteActivityIcon(id: string): Promise<void> {
  await api.delete<void>(path(id));
}

export async function getActivityIconUsage(id: string): Promise<ActivityIconUsage> {
  const usage = record(record(await api.get<unknown>(path(id))).usage);
  if (typeof usage.rules !== "number" || typeof usage.pending_proposals !== "number") invalid();
  return { rules: usage.rules as number, pendingProposals: usage.pending_proposals as number };
}

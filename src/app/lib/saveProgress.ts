/**
 * The Admin full-record editor saves through several independent requests (MPA details, component writes, boundary drafts), so a failure or
 * a cancelled safeguard prompt partway through can leave earlier writes saved. This log records each completed write so the message to the
 * user states exactly what was saved. A single transactional backend operation would remove the gap; until then this keeps it visible.
 */
import { SafeguardCancelled } from "./proposalSafeguards.ts";
import { getApiErrorMessage } from "../api/errors.ts";

export interface SaveLog {
  readonly steps: readonly string[];
  record(step: string): void;
}

export function createSaveLog(): SaveLog {
  const steps: string[] = [];
  return { steps, record: (step) => { steps.push(step); } };
}

export function describeSaveStop(log: SaveLog, error: unknown): string {
  const cancelled = error instanceof SafeguardCancelled;
  const reason = cancelled ? "Saving was cancelled." : `Unable to save the MPA record: ${getApiErrorMessage(error)}`;
  if (log.steps.length === 0) return `${reason} Nothing was saved.`;
  return `${reason} Already saved before it stopped: ${log.steps.join("; ")}. The record has been refreshed; review it before saving again.`;
}

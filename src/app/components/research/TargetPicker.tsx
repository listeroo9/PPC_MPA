import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Search, X } from "lucide-react";
import { getApiErrorMessage } from "../../api/errors";
import type { ResearchTarget, ResearchTargetPage } from "../../api/researchTargets";
import type { PickedTarget } from "../../lib/researchRequestItems";
import { InlineAlert } from "../ds/InlineAlert";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Skeleton } from "../ui/skeleton";

/**
 * Searchable record picker for one dataset (Phase 2C-E).
 *
 * The data source is a prop: researcher pages pass the PUBLIC catalog, Admin pages pass the
 * Admin-only target search. Native radios / checkboxes keep keyboard and screen-reader behaviour;
 * results page in with "Load more" so large catalogs never render at once. All text is rendered as
 * text (never HTML).
 */
export interface TargetPickerProps {
  /** Stable id prefix (unique on the page). */
  id: string;
  /** Visible group label, e.g. "Choose MPAs". */
  label: string;
  mode: "single" | "multiple";
  selected: PickedTarget[];
  onChange: (next: PickedTarget[]) => void;
  load: (query: { search: string; page: number; signal: AbortSignal }) => Promise<ResearchTargetPage>;
  max?: number;
  /** Ids that must not be offered (e.g. records already chosen another way). */
  excludeIds?: string[];
  emptyText?: string;
  searchPlaceholder?: string;
}

const SEARCH_DELAY_MS = 300;

export function TargetPicker({
  id,
  label,
  mode,
  selected,
  onChange,
  load,
  max = 100,
  excludeIds = [],
  emptyText = "No records match.",
  searchPlaceholder = "Search by name",
}: TargetPickerProps) {
  const groupName = useId();
  const [searchInput, setSearchInput] = useState("");
  // One query object, so a new search always restarts at page 1 with exactly one request.
  const [query, setQuery] = useState({ search: "", page: 1 });
  const [results, setResults] = useState<ResearchTarget[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const loadRef = useRef(load);
  loadRef.current = load;

  const runSearch = useCallback((value: string) => {
    setQuery((current) => (current.search === value ? current : { search: value, page: 1 }));
  }, []);

  // Debounced search while typing; Enter searches immediately.
  useEffect(() => {
    const timer = setTimeout(() => runSearch(searchInput.trim()), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [searchInput, runSearch]);

  useEffect(() => {
    const controller = new AbortController();
    const { search, page } = query;
    setLoading(true);
    setError(null);
    loadRef.current({ search, page, signal: controller.signal })
      .then((result) => {
        if (controller.signal.aborted) return;
        setResults((current) => (page === 1 ? result.results : [...current, ...result.results.filter((row) => !current.some((existing) => existing.id === row.id))]));
        setHasMore(result.hasMore);
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setError(getApiErrorMessage(cause));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [query, attempt]);

  const isSelected = useCallback((targetId: string) => selected.some((target) => target.id === targetId), [selected]);
  const atLimit = mode === "multiple" && selected.length >= max;

  const toggle = (target: ResearchTarget, checked: boolean) => {
    const picked = { id: target.id, label: target.label };
    if (mode === "single") {
      onChange(checked ? [picked] : []);
      return;
    }
    if (checked) {
      if (!isSelected(target.id) && selected.length < max) onChange([...selected, picked]);
    } else {
      onChange(selected.filter((item) => item.id !== target.id));
    }
  };

  const visible = results.filter((row) => !excludeIds.includes(row.id));
  const countText = mode === "single"
    ? (selected.length ? "1 record selected" : "No record selected")
    : `${selected.length} record${selected.length === 1 ? "" : "s"} selected${atLimit ? ` (limit ${max})` : ""}`;

  return (
    <div className="space-y-3" data-target-picker={id}>
      <div className="flex gap-2">
        <label htmlFor={`${id}-search`} className="sr-only">Search {label.toLowerCase()}</label>
        <div className="relative min-w-0 flex-1">
          <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-fg-muted" />
          <Input
            id={`${id}-search`}
            type="search"
            value={searchInput}
            maxLength={100}
            placeholder={searchPlaceholder}
            className="pl-9"
            onChange={(event) => setSearchInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                runSearch(searchInput.trim());
              }
            }}
          />
        </div>
      </div>

      <fieldset className="min-w-0">
        <legend className="mb-1 text-sm font-medium text-fg">{label}</legend>
        <p role="status" aria-live="polite" className="mb-2 text-xs text-fg-secondary" data-picker-count>{countText}</p>
        {error ? (
          <InlineAlert tone="danger" role="alert">
            <p>Could not load records: {error}</p>
            <Button type="button" size="sm" variant="secondary" className="mt-2" onClick={() => setAttempt((value) => value + 1)}>Try again</Button>
          </InlineAlert>
        ) : (
          <div className="max-h-72 overflow-y-auto overscroll-contain rounded-md border border-line bg-surface">
            {loading && results.length === 0 ? (
              <div role="status" aria-label="Loading records" className="space-y-2 p-3">
                {[0, 1, 2].map((row) => <Skeleton key={row} className="h-8 w-full" />)}
              </div>
            ) : visible.length === 0 ? (
              <p className="p-3 text-sm text-fg-muted">{emptyText}</p>
            ) : (
              <ul className="divide-y divide-line">
                {visible.map((row) => {
                  const checked = isSelected(row.id);
                  return (
                    <li key={row.id}>
                      <label className="flex min-h-11 cursor-pointer items-start gap-3 px-3 py-2 text-sm hover:bg-hover has-[:focus-visible]:bg-hover">
                        <input
                          type={mode === "single" ? "radio" : "checkbox"}
                          name={mode === "single" ? groupName : undefined}
                          className="mt-0.5 size-4 shrink-0 accent-[var(--brand)] pointer-coarse:size-5"
                          checked={checked}
                          disabled={!checked && atLimit}
                          onChange={(event) => toggle(row, event.target.checked)}
                        />
                        <span className="min-w-0">
                          <span className="block break-words text-fg">{row.label}</span>
                          {row.detail && <span className="block break-words text-xs text-fg-muted">{row.detail}</span>}
                        </span>
                      </label>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        )}
        {hasMore && !error && (
          <Button type="button" variant="secondary" size="sm" className="mt-2" loading={loading} disabled={loading} onClick={() => setQuery((current) => ({ ...current, page: current.page + 1 }))}>
            {loading ? "Loading…" : "Load more"}
          </Button>
        )}
      </fieldset>

      {selected.length > 0 && (
        <div className="space-y-1">
          <p className="text-xs font-medium text-fg-secondary">Selected</p>
          <ul className="flex flex-wrap gap-1.5" aria-label={`Selected for ${label.toLowerCase()}`}>
            {selected.map((target) => (
              <li key={target.id} className="inline-flex max-w-full items-center gap-1 rounded border border-line-strong bg-surface-raised py-0.5 pl-2 pr-0.5 text-xs text-fg">
                <span className="min-w-0 truncate" title={target.label}>{target.label}</span>
                <button
                  type="button"
                  className="inline-flex size-7 shrink-0 items-center justify-center rounded text-fg-muted hover:bg-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                  aria-label={`Remove ${target.label}`}
                  onClick={() => onChange(selected.filter((item) => item.id !== target.id))}
                >
                  <X aria-hidden="true" className="size-3.5" />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

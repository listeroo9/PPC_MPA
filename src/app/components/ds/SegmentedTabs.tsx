import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { cn } from "../ui/utils";

export interface SegmentedTabItem {
  value: string;
  label: ReactNode;
  /** Quiet secondary text after the label (e.g. a completion count "3/17"). */
  count?: ReactNode;
}

/**
 * A segmented control for an ordered set of stages: one rounded track and ONE indicator pill that travels behind the selected segment (the
 * segments themselves keep their labels still; only the text colour changes).
 *
 *  - tablist / tab / aria-selected, a roving tabindex, and the arrow-key pattern: ArrowRight / ArrowLeft move to the next / previous stage (no
 *    wrap: the stages are an ordered flow), Home goes to the first, End to the last. The key selects the stage and keeps focus on its tab.
 *    Each tab points (`aria-controls`) at the panel the caller renders (`panelId`, `role="tabpanel"`, labelled by `${idPrefix}-tab-${value}`).
 *  - the pill is decorative (`aria-hidden`), moves with transform + width over --motion-pill (no bounce, no overshoot), may jump straight
 *    from the first segment to the last, and is placed WITHOUT animation on the first paint and under reduced motion (the global rule zeroes it).
 *  - on narrow screens the track scrolls sideways instead of shrinking labels; the pill sits inside the scrolling content so it stays aligned,
 *    and the selected segment is brought into view. Segments are at least 44px tall on touch screens.
 */
export function SegmentedTabs({ items, value, onValueChange, ariaLabel, idPrefix, panelId, className }: {
  items: SegmentedTabItem[];
  value: string;
  onValueChange: (value: string) => void;
  ariaLabel: string;
  idPrefix: string;
  panelId: string;
  className?: string;
}) {
  const track = useRef<HTMLDivElement>(null);
  const tabs = useRef(new Map<string, HTMLButtonElement>());
  const [pill, setPill] = useState<{ x: number; width: number } | null>(null);
  const [animated, setAnimated] = useState(false);

  const measure = useCallback(() => {
    const tab = tabs.current.get(value);
    if (!tab) return;
    setPill((current) => (current && current.x === tab.offsetLeft && current.width === tab.offsetWidth ? current : { x: tab.offsetLeft, width: tab.offsetWidth }));
  }, [value]);

  // Place the pill before paint (no flash at the origin), then allow it to travel from the next change on.
  useLayoutEffect(() => { measure(); }, [measure, items.length]);
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => setAnimated(true));
    return () => window.cancelAnimationFrame(frame);
  }, []);
  // The track or a label can change size (resize, wrapped counts, fonts): keep the pill on its segment, without animating those corrections.
  useEffect(() => {
    const element = track.current;
    if (!element || typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(() => measure());
    observer.observe(element);
    tabs.current.forEach((tab) => observer.observe(tab));
    return () => observer.disconnect();
  }, [measure, items.length]);
  // A narrow track scrolls: bring the selected segment into view (horizontally only, never the page or the dialog behind).
  useEffect(() => {
    const element = track.current;
    const tab = tabs.current.get(value);
    if (!element || !tab) return;
    const left = tab.offsetLeft;
    const right = left + tab.offsetWidth;
    if (left < element.scrollLeft) element.scrollTo({ left: Math.max(0, left - 8), behavior: "auto" });
    else if (right > element.scrollLeft + element.clientWidth) element.scrollTo({ left: right - element.clientWidth + 8, behavior: "auto" });
  }, [value]);

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const index = items.findIndex((item) => item.value === value);
    let next = index;
    if (event.key === "ArrowRight") next = Math.min(items.length - 1, index + 1);
    else if (event.key === "ArrowLeft") next = Math.max(0, index - 1);
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = items.length - 1;
    else return;
    event.preventDefault();
    if (next !== index) onValueChange(items[next].value);
    tabs.current.get(items[next].value)?.focus();
  };

  return (
    <div
      ref={track}
      role="tablist"
      aria-label={ariaLabel}
      data-segmented-track=""
      className={cn("relative flex w-full overflow-x-auto rounded-lg border border-line bg-surface-raised p-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden", className)}
    >
      {pill && (
        <span
          aria-hidden="true"
          data-segmented-pill=""
          className={cn("pointer-events-none absolute bottom-1 left-0 top-1 rounded-md bg-selected shadow-sm", animated && "motion-pill")}
          style={{ transform: `translateX(${pill.x}px)`, width: pill.width }}
        />
      )}
      {items.map((item) => {
        const selected = item.value === value;
        return (
          <button
            key={item.value}
            ref={(element) => { if (element) tabs.current.set(item.value, element); else tabs.current.delete(item.value); }}
            type="button"
            role="tab"
            id={`${idPrefix}-tab-${item.value}`}
            aria-selected={selected}
            aria-controls={panelId}
            tabIndex={selected ? 0 : -1}
            data-value={item.value}
            onClick={() => onValueChange(item.value)}
            onKeyDown={onKeyDown}
            className={cn(
              "relative z-10 flex min-h-10 shrink-0 flex-1 items-center justify-center whitespace-nowrap rounded-md px-4 py-1.5 text-sm font-medium outline-none transition-colors duration-(--motion-fast) focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand pointer-coarse:min-h-11",
              selected ? "text-fg" : "text-fg-secondary hover:text-fg",
            )}
          >
            {item.label}
            {item.count !== undefined && <span className={cn("ml-1.5 tabular-nums", selected ? "text-fg-secondary" : "text-fg-muted")}>{item.count}</span>}
          </button>
        );
      })}
    </div>
  );
}

import { Search, ShieldAlert } from "lucide-react";

import { MapColorModeSelector, type MapColorMode } from "../spatial/MapColorModeSelector";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { cn } from "../ui/utils";

/**
 * Phase 2F-I-C: the phone presentation's controls strip for the public map, drawn above the map in place of the desktop heading,
 * description and action bar. It holds NO state of its own: the search text, the colour mode and the Approved incidents switch all come
 * from (and go back to) the public map controller, so this strip and the desktop controls can never disagree and only one of them is
 * ever mounted.
 *
 *   row 1  search (one labelled field; focusing or typing asks the page to show the existing list of matches) + Approved incidents
 *   row 2  map colours: Components | Classification | Effectiveness, one line, full width
 *
 * A phone held sideways has room for everything on one row (the search field grows from 10rem). The colour options never shrink below
 * their words: sideways the search field gives way, and on a narrow phone with large text the options wrap onto a second line instead
 * of being clipped.
 */
export function PublicPhoneChrome({ query, onQueryChange, onSearchActive, colorMode, onColorModeChange, showIncidents, onToggleIncidents }: {
  query: string;
  onQueryChange: (query: string) => void;
  /** The visitor started a search (focused or typed): the page may bring up the list of matches. */
  onSearchActive: () => void;
  colorMode: MapColorMode;
  onColorModeChange: (mode: MapColorMode) => void;
  showIncidents: boolean;
  onToggleIncidents: () => void;
}) {
  return (
    <div data-phone-chrome="" className="flex w-full flex-wrap items-center gap-2">
      <div className="flex min-w-0 flex-[1_1_100%] items-center gap-2 min-[640px]:flex-[1_1_10rem]">
        <div className="relative min-w-0 flex-1">
          <Label htmlFor="public-map-search" className="sr-only">Search public MPAs</Label>
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-fg-muted" aria-hidden="true" />
          <Input
            id="public-map-search"
            type="search"
            value={query}
            onChange={(event) => { onQueryChange(event.target.value); onSearchActive(); }}
            onFocus={onSearchActive}
            placeholder="Search MPAs"
            autoComplete="off"
            enterKeyHint="search"
            className="h-11 pl-9 text-base"
          />
        </div>
        <Button
          type="button"
          variant="secondary"
          aria-pressed={showIncidents}
          onClick={onToggleIncidents}
          className={cn("h-11 shrink-0 gap-1.5 px-3", showIncidents && "border-brand bg-selected text-fg hover:bg-selected")}
        >
          <ShieldAlert aria-hidden="true" />
          <span aria-hidden="true" className="max-[359px]:hidden">Incidents</span>
          <span className="sr-only">Approved incidents</span>
        </Button>
      </div>
      <MapColorModeSelector compact value={colorMode} onChange={onColorModeChange} className="flex-1 max-[639px]:flex-wrap min-[640px]:min-w-fit [&>button]:min-h-10 [&>button]:min-w-fit [&>button]:flex-1 [&>button]:px-2" />
    </div>
  );
}

import { Palette, Search, ShieldAlert } from "lucide-react";

import { MAP_COLOR_MODE_OPTIONS, MapColorModeSelector, type MapColorMode } from "../spatial/MapColorModeSelector";
import { Button } from "../ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "../ui/dropdown-menu";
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
 *
 * MOBILE-01 (D) `condensed`: on a short portrait screen (large text on a small phone) the three colour options would take two rows above the
 * map. There the colours become one 44px menu button on the search row (a radio menu with the same three full names; the button's name
 * says the current colouring), and the Incidents label is icon-only, so the strip is a single row and the map keeps the height.
 */
export function PublicPhoneChrome({ query, onQueryChange, onSearchActive, colorMode, onColorModeChange, showIncidents, onToggleIncidents, condensed = false }: {
  query: string;
  onQueryChange: (query: string) => void;
  /** The visitor started a search (focused or typed): the page may bring up the list of matches. */
  onSearchActive: () => void;
  colorMode: MapColorMode;
  onColorModeChange: (mode: MapColorMode) => void;
  showIncidents: boolean;
  onToggleIncidents: () => void;
  condensed?: boolean;
}) {
  const currentColors = MAP_COLOR_MODE_OPTIONS.find((option) => option.value === colorMode) ?? MAP_COLOR_MODE_OPTIONS[0];
  return (
    <div data-phone-chrome="" className="flex w-full flex-wrap items-center gap-2">
      {/* condensed: the field never shrinks below its icon padding plus two characters (3.5rem): where even that does not fit (320px at 200% text) the colour button wraps onto a second row instead of overlapping */}
      <div className={cn("flex min-w-0 flex-[1_1_100%] items-center gap-2 min-[640px]:flex-[1_1_10rem]", condensed && "flex-wrap")}>
        <div className={cn("relative flex-1", condensed ? "min-w-[3.5rem]" : "min-w-0")}>
          <Label htmlFor="public-map-search" className="sr-only">Search public MPAs</Label>
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-fg-muted" aria-hidden="true" />
          <Input
            id="public-map-search"
            type="search"
            value={query}
            onChange={(event) => { onQueryChange(event.target.value); onSearchActive(); }}
            onFocus={onSearchActive}
            placeholder={condensed ? "Search" : "Search MPAs"}
            autoComplete="off"
            enterKeyHint="search"
            className="h-11 text-ellipsis pl-9 text-base"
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
          <span aria-hidden="true" className={condensed ? "hidden" : "max-[359px]:hidden"}>Incidents</span>
          <span className="sr-only">Approved incidents</span>
        </Button>
        {condensed && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="secondary" aria-label={`Map colours: ${currentColors.label}`} className="h-11 min-w-11 shrink-0 px-3">
                <Palette aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-[12rem]">
              <DropdownMenuLabel>Map colours</DropdownMenuLabel>
              <DropdownMenuRadioGroup value={colorMode} onValueChange={(value) => onColorModeChange(value as MapColorMode)}>
                {MAP_COLOR_MODE_OPTIONS.map((option) => (
                  <DropdownMenuRadioItem key={option.value} value={option.value} className="min-h-11 text-base">{option.label}</DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
      {!condensed && <MapColorModeSelector compact value={colorMode} onChange={onColorModeChange} className="flex-1 max-[639px]:flex-wrap min-[640px]:min-w-fit [&>button]:min-h-11 [&>button]:min-w-fit [&>button]:flex-1 [&>button]:px-2" />}
    </div>
  );
}

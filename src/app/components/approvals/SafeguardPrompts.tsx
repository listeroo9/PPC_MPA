import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { listOrdinances, type OrdinanceSummary } from "../../api/ordinances.ts";
import type { DeclaredAreaSourceInput } from "../../api/mpas.ts";
import {
  runWithSafeguards,
  type SafeguardExtras,
  type SafeguardPrompt,
} from "../../lib/proposalSafeguards.ts";
import { Field } from "../ds/Field";
import { InlineAlert } from "../ds/InlineAlert";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { NativeSelect } from "../ui/native-select";

const NO_ORDINANCE = "";

// These prompts can open over the manual-entry record dialog (z-index 1990/2000), so they sit above it; otherwise they would open behind
// that dialog and could not be answered.
function AreaSourceDialog({ prompt, onDone }: { prompt: Extract<SafeguardPrompt, { kind: "areaSource" }>; onDone: (value: DeclaredAreaSourceInput | null) => void }) {
  const [justification, setJustification] = useState("");
  const [ordinanceId, setOrdinanceId] = useState(NO_ORDINANCE);
  const [reference, setReference] = useState("");
  const [ordinances, setOrdinances] = useState<OrdinanceSummary[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!prompt.mpaId) return;
    const controller = new AbortController();
    void listOrdinances({ mpa_id: prompt.mpaId, lifecycle_status: "active" }, controller.signal)
      .then((response) => {
        if (!controller.signal.aborted) {
          setOrdinances(response.results.filter((row) => row.legalStatus === "active" || row.legalStatus === "amended"));
        }
      })
      .catch(() => { /* a written reference remains available */ });
    return () => controller.abort();
  }, [prompt.mpaId]);

  const submit = () => {
    if (!justification.trim()) {
      setError("Explain why the declared legal area changes.");
      return;
    }
    if (!ordinanceId && !reference.trim()) {
      setError("Choose a linked source ordinance or enter a written source reference.");
      return;
    }
    onDone({ justification: justification.trim(), sourceOrdinanceId: ordinanceId || null, sourceReference: reference.trim() || null });
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onDone(null); }}>
      <DialogContent size="sm" overlayClassName="!z-[2090]" className="!z-[2100]">
        <DialogHeader>
          <DialogTitle>Declared legal area source</DialogTitle>
          <DialogDescription>{prompt.message}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <Field id="area-source-justification" label="Justification" required>
            <Textarea id="area-source-justification" rows={3} maxLength={4000} value={justification} onChange={(event) => { setJustification(event.target.value); setError(null); }} />
          </Field>
          <Field id="area-source-ordinance" label="Linked source ordinance" hint="Active ordinances linked to this MPA. The server checks the link again.">
            <NativeSelect
              id="area-source-ordinance"
              value={ordinanceId}
              onChange={(event) => { setOrdinanceId(event.target.value); setError(null); }}
              className="w-full"
            >
              <option value={NO_ORDINANCE}>No linked ordinance</option>
              {ordinances.map((ordinance) => <option key={ordinance.id} value={ordinance.id}>Ordinance {ordinance.number}: {ordinance.title}</option>)}
            </NativeSelect>
          </Field>
          <Field id="area-source-reference" label="Written source reference" hint="Recorded as an unverified citation; approval does not verify it.">
            <Input id="area-source-reference" maxLength={2000} value={reference} onChange={(event) => { setReference(event.target.value); setError(null); }} />
          </Field>
          {error && <InlineAlert tone="danger" role="alert"><p>{error}</p></InlineAlert>}
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="secondary" onClick={() => onDone(null)}>Cancel</Button>
          <Button type="button" onClick={submit}>Continue</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function VisibilityDialog({ prompt, onDone }: { prompt: Extract<SafeguardPrompt, { kind: "visibility" }>; onDone: (value: boolean) => void }) {
  const [confirmed, setConfirmed] = useState(false);
  const name = prompt.mpaName || "this MPA";
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onDone(false); }}>
      <DialogContent size="sm" overlayClassName="!z-[2090]" className="!z-[2100]">
        <DialogHeader>
          <DialogTitle>Public map impact: {name}</DialogTitle>
          <DialogDescription>{prompt.message}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <div className="flex items-start gap-2">
            <Checkbox id="safeguard-visibility-confirm" checked={confirmed} onCheckedChange={(checked) => setConfirmed(checked === true)} className="mt-0.5" />
            <label htmlFor="safeguard-visibility-confirm" className="text-sm text-fg">
              I understand that saving removes {name} from the public map until the affected component has a published boundary.
            </label>
          </div>
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="secondary" onClick={() => onDone(false)}>Cancel</Button>
          <Button type="button" disabled={!confirmed} onClick={() => onDone(true)}>Save and remove from public map</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ConfirmDialog({ prompt, onDone }: { prompt: Extract<SafeguardPrompt, { kind: "confirm" }>; onDone: (value: boolean) => void }) {
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onDone(false); }}>
      <DialogContent size="sm" overlayClassName="!z-[2090]" className="!z-[2100]">
        <DialogHeader>
          <DialogTitle>{prompt.title}</DialogTitle>
          <DialogDescription>{prompt.message}</DialogDescription>
        </DialogHeader>
        {prompt.details && prompt.details.length > 0 && (
          <ul className="list-disc space-y-1 pl-5 text-sm text-fg" aria-label="Changes to review">
            {prompt.details.map((detail) => <li key={detail}>{detail}</li>)}
          </ul>
        )}
        <DialogFooter>
          <Button type="button" variant="secondary" onClick={() => onDone(false)}>Cancel</Button>
          <Button type="button" onClick={() => onDone(true)}>{prompt.confirmLabel}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Resolves server safeguards (public-map impact, declared-area source, duplicate confirmations) with an explicit user decision and a
 * retry. Render `prompts` once in the page.
 */
export function useSafeguardPrompts(): {
  prompts: ReactNode;
  run: <T>(attempt: (extras: SafeguardExtras) => Promise<T>, options?: { mpaId?: string | null }) => Promise<T>;
} {
  const [active, setActive] = useState<SafeguardPrompt | null>(null);
  const resolver = useRef<((value: unknown) => void) | null>(null);

  const ask = useCallback((prompt: SafeguardPrompt) => new Promise<unknown>((resolve) => {
    resolver.current = resolve;
    setActive(prompt);
  }), []);

  const settle = useCallback((value: unknown) => {
    const resolve = resolver.current;
    resolver.current = null;
    setActive(null);
    resolve?.(value);
  }, []);

  const run = useCallback(<T,>(attempt: (extras: SafeguardExtras) => Promise<T>, options: { mpaId?: string | null } = {}) =>
    runWithSafeguards(attempt, ask, options), [ask]);

  const prompts = active?.kind === "areaSource"
    ? <AreaSourceDialog key="area" prompt={active} onDone={settle} />
    : active?.kind === "visibility"
      ? <VisibilityDialog key="visibility" prompt={active} onDone={settle} />
      : active?.kind === "confirm"
        ? <ConfirmDialog key="confirm" prompt={active} onDone={settle} />
        : null;
  return { prompts, run };
}

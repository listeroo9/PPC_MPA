import { useCallback, useEffect, useState } from "react";
import { Copy, KeyRound, Plus } from "lucide-react";
import {
  RESEARCH_SCOPES,
  RESEARCH_SCOPE_DETAILS,
  createResearchApiClient,
  listResearchApiAccessLogs,
  listResearchApiClients,
  revokeResearchApiClient,
  rotateResearchApiClient,
  type ResearchAccessLogEntry,
  type ResearchApiClient,
  type ResearchClientEffectiveStatus,
  type ResearchScope,
} from "../api/researchClients";
import { getApiErrorMessage } from "../api/errors";
import { ListPagination } from "../components/ListPagination";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "../components/ui/alert-dialog";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import { Textarea } from "../components/ui/textarea";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../components/ui/table";

const PAGE_SIZE = 25;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const STATUS_LABELS: Record<ResearchClientEffectiveStatus, string> = {
  active: "Active",
  expired: "Expired",
  revoked: "Revoked",
};

const STATUS_CLASSES: Record<ResearchClientEffectiveStatus, string> = {
  active: "border-emerald-300 bg-emerald-50 text-emerald-800",
  expired: "border-amber-300 bg-amber-50 text-amber-900",
  revoked: "border-slate-300 bg-slate-100 text-slate-700",
};

function formatDateTime(value: string | null, empty = "—"): string {
  if (!value) return empty;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

export function ResearchStatusBadge({ status }: { status: ResearchClientEffectiveStatus }) {
  return (
    <Badge variant="outline" className={STATUS_CLASSES[status]} data-research-status={status}>
      {STATUS_LABELS[status]}
    </Badge>
  );
}

function ScopeChips({ scopes }: { scopes: ResearchScope[] }) {
  return (
    <div className="flex flex-wrap gap-1">
      {scopes.map((scope) => (
        <span
          key={scope}
          title={`${scope} — ${RESEARCH_SCOPE_DETAILS[scope].availability}`}
          className="rounded border border-slate-300 bg-white px-1.5 py-0.5 text-xs text-slate-700"
        >
          {RESEARCH_SCOPE_DETAILS[scope].label}
        </span>
      ))}
    </div>
  );
}

interface CreateFormState {
  name: string;
  organization: string;
  contactEmail: string;
  purpose: string;
  scopes: ResearchScope[];
  expiresAt: string;
}

const EMPTY_FORM: CreateFormState = {
  name: "",
  organization: "",
  contactEmail: "",
  purpose: "",
  scopes: [],
  expiresAt: "",
};

export function validateResearchClientForm(form: CreateFormState, now = new Date()): string[] {
  const errors: string[] = [];
  if (!form.name.trim()) errors.push("Client name is required.");
  if (!form.organization.trim()) errors.push("Organization is required.");
  if (!EMAIL_PATTERN.test(form.contactEmail.trim())) errors.push("Enter a valid contact email.");
  if (!form.purpose.trim()) errors.push("Purpose is required.");
  if (form.scopes.length === 0) errors.push("Select at least one read scope.");
  if (form.expiresAt) {
    const expiry = new Date(form.expiresAt);
    if (Number.isNaN(expiry.getTime()) || expiry <= now) errors.push("Expiration must be in the future.");
  }
  return errors;
}

/** One-time secret. Held only in component state and cleared on close. */
interface RevealState {
  credential: string;
  clientName: string;
  kind: "created" | "rotated";
}

export default function ResearchApiAccess() {
  const [clients, setClients] = useState<ResearchApiClient[]>([]);
  const [count, setCount] = useState(0);
  const [page, setPage] = useState(1);
  const [hasNext, setHasNext] = useState(false);
  const [hasPrevious, setHasPrevious] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);

  const [createOpen, setCreateOpen] = useState(false);
  const [form, setForm] = useState<CreateFormState>(EMPTY_FORM);
  const [formErrors, setFormErrors] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);

  const [reveal, setReveal] = useState<RevealState | null>(null);
  const [copied, setCopied] = useState(false);

  const [detailClient, setDetailClient] = useState<ResearchApiClient | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<ResearchApiClient | null>(null);
  const [revokeReason, setRevokeReason] = useState("");
  const [revokeError, setRevokeError] = useState<string | null>(null);
  const [rotateTarget, setRotateTarget] = useState<ResearchApiClient | null>(null);
  const [rotateError, setRotateError] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState(false);

  const [logsClient, setLogsClient] = useState<ResearchApiClient | null>(null);
  const [logs, setLogs] = useState<ResearchAccessLogEntry[]>([]);
  const [logsCount, setLogsCount] = useState(0);
  const [logsPage, setLogsPage] = useState(1);
  const [logsHasNext, setLogsHasNext] = useState(false);
  const [logsHasPrevious, setLogsHasPrevious] = useState(false);
  const [logsLoading, setLogsLoading] = useState(false);
  const [logsError, setLogsError] = useState<string | null>(null);

  const reload = useCallback(() => setReloadToken((value) => value + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setLoadError(null);
    listResearchApiClients({ page, pageSize: PAGE_SIZE, signal: controller.signal })
      .then((result) => {
        setClients(result.results);
        setCount(result.count);
        setHasNext(result.next !== null);
        setHasPrevious(result.previous !== null);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setClients([]);
        setCount(0);
        setLoadError(getApiErrorMessage(error));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [page, reloadToken]);

  useEffect(() => {
    if (!logsClient) return;
    const controller = new AbortController();
    setLogsLoading(true);
    setLogsError(null);
    listResearchApiAccessLogs(logsClient.id, { page: logsPage, pageSize: PAGE_SIZE, signal: controller.signal })
      .then((result) => {
        setLogs(result.results);
        setLogsCount(result.count);
        setLogsHasNext(result.next !== null);
        setLogsHasPrevious(result.previous !== null);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setLogs([]);
        setLogsCount(0);
        setLogsError(getApiErrorMessage(error));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLogsLoading(false);
      });
    return () => controller.abort();
  }, [logsClient, logsPage]);

  const openCreate = () => {
    setForm(EMPTY_FORM);
    setFormErrors([]);
    setCreateOpen(true);
  };

  const toggleScope = (scope: ResearchScope, checked: boolean) => {
    setForm((current) => ({
      ...current,
      scopes: checked
        ? RESEARCH_SCOPES.filter((item) => item === scope || current.scopes.includes(item))
        : current.scopes.filter((item) => item !== scope),
    }));
  };

  const submitCreate = async () => {
    const errors = validateResearchClientForm(form);
    setFormErrors(errors);
    if (errors.length > 0) return;
    setSubmitting(true);
    try {
      const issued = await createResearchApiClient({
        name: form.name.trim(),
        organization: form.organization.trim(),
        contactEmail: form.contactEmail.trim(),
        purpose: form.purpose.trim(),
        scopes: form.scopes,
        expiresAt: form.expiresAt ? new Date(form.expiresAt).toISOString() : null,
      });
      setCreateOpen(false);
      setForm(EMPTY_FORM);
      setCopied(false);
      setReveal({ credential: issued.credential, clientName: issued.client.name, kind: "created" });
      reload();
    } catch (error) {
      setFormErrors([getApiErrorMessage(error)]);
    } finally {
      setSubmitting(false);
    }
  };

  // Closing the reveal discards the only in-memory copy of the secret.
  const closeReveal = () => {
    setReveal(null);
    setCopied(false);
  };

  const copyCredential = async () => {
    if (!reveal) return;
    try {
      await navigator.clipboard.writeText(reveal.credential);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  const submitRevoke = async () => {
    if (!revokeTarget) return;
    if (!revokeReason.trim()) {
      setRevokeError("A revocation reason is required.");
      return;
    }
    setActionBusy(true);
    setRevokeError(null);
    try {
      const updated = await revokeResearchApiClient(revokeTarget.id, revokeReason.trim());
      setClients((current) => current.map((client) => (client.id === updated.id ? updated : client)));
      setDetailClient((current) => (current?.id === updated.id ? updated : current));
      setRevokeTarget(null);
      setRevokeReason("");
      reload();
    } catch (error) {
      setRevokeError(getApiErrorMessage(error));
    } finally {
      setActionBusy(false);
    }
  };

  const submitRotate = async () => {
    if (!rotateTarget) return;
    setActionBusy(true);
    setRotateError(null);
    try {
      const issued = await rotateResearchApiClient(rotateTarget.id);
      setRotateTarget(null);
      setDetailClient(null);
      setCopied(false);
      setReveal({ credential: issued.credential, clientName: issued.client.name, kind: "rotated" });
      reload();
    } catch (error) {
      setRotateError(getApiErrorMessage(error));
    } finally {
      setActionBusy(false);
    }
  };

  const openLogs = (client: ResearchApiClient) => {
    setLogs([]);
    setLogsCount(0);
    setLogsPage(1);
    setLogsClient(client);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-semibold text-slate-950">
            <KeyRound className="h-6 w-6" aria-hidden="true" />
            Research API Access
          </h1>
          <p className="text-sm text-slate-600">
            Manage read-only credentials for approved external research clients.
          </p>
        </div>
        <Button type="button" onClick={openCreate}>
          <Plus className="mr-1 h-4 w-4" aria-hidden="true" />
          Create Research Client
        </Button>
      </div>

      <p className="rounded-md border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-950">
        MPA metadata and Current/Verified spatial boundary endpoints (including GeoJSON) are available.
        Ordinance, effectiveness and ecosystem endpoints are not released yet, so those scopes grant no
        data today.
      </p>

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Research clients ({count})</CardTitle>
          <CardDescription>Credentials are shown once at creation or rotation and cannot be retrieved later.</CardDescription>
        </CardHeader>
        <CardContent>
          {loadError && (
            <p role="alert" className="mb-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900">
              Unable to load research clients: {loadError}
            </p>
          )}
          {loading ? (
            <p role="status" className="text-sm text-slate-600">Loading research clients…</p>
          ) : clients.length === 0 && !loadError ? (
            <p className="text-sm text-slate-600">No research clients have been created.</p>
          ) : (
            <div className="overflow-x-auto">
              <Table aria-label="Research API clients">
                <TableHeader>
                  <TableRow>
                    <TableHead>Client</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Scopes</TableHead>
                    <TableHead>Expires</TableHead>
                    <TableHead>Last used</TableHead>
                    <TableHead>Token prefix</TableHead>
                    <TableHead>Created</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {clients.map((client) => (
                    <TableRow key={client.id} data-research-client={client.id}>
                      <TableCell>
                        <p className="font-medium text-slate-900">{client.name}</p>
                        <p className="text-xs text-slate-600">{client.organization}</p>
                      </TableCell>
                      <TableCell><ResearchStatusBadge status={client.effectiveStatus} /></TableCell>
                      <TableCell><ScopeChips scopes={client.scopes} /></TableCell>
                      <TableCell className="text-xs">{formatDateTime(client.expiresAt, "Never")}</TableCell>
                      <TableCell className="text-xs">{formatDateTime(client.lastUsedAt, "Never")}</TableCell>
                      <TableCell><code className="text-xs">ppcr_{client.tokenPrefix}_…</code></TableCell>
                      <TableCell className="text-xs">{formatDateTime(client.createdAt)}</TableCell>
                      <TableCell>
                        <div className="flex flex-wrap justify-end gap-1">
                          <Button type="button" size="sm" variant="outline" onClick={() => setDetailClient(client)}>View</Button>
                          <Button type="button" size="sm" variant="outline" onClick={() => openLogs(client)}>Access logs</Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={client.effectiveStatus !== "active"}
                            onClick={() => { setRotateError(null); setRotateTarget(client); }}
                          >
                            Rotate
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="destructive"
                            disabled={client.status === "revoked"}
                            onClick={() => { setRevokeReason(""); setRevokeError(null); setRevokeTarget(client); }}
                          >
                            Revoke
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
          {count > PAGE_SIZE && (
            <ListPagination
              count={count}
              page={page}
              pageSize={PAGE_SIZE}
              hasPrevious={hasPrevious}
              hasNext={hasNext}
              onPageChange={setPage}
            />
          )}
        </CardContent>
      </Card>

      {/* Create */}
      <Dialog open={createOpen} onOpenChange={(open) => { if (!submitting) setCreateOpen(open); }}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>Create Research Client</DialogTitle>
            <DialogDescription>
              Issues a read-only credential for an approved external research client. The credential is shown once.
            </DialogDescription>
          </DialogHeader>
          <form
            className="space-y-3"
            noValidate
            onSubmit={(event) => { event.preventDefault(); void submitCreate(); }}
          >
            <div className="space-y-1">
              <Label htmlFor="research-client-name">Client name *</Label>
              <Input id="research-client-name" maxLength={200} value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="research-client-organization">Organization *</Label>
              <Input id="research-client-organization" maxLength={255} value={form.organization} onChange={(event) => setForm({ ...form, organization: event.target.value })} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="research-client-email">Contact email *</Label>
              <Input id="research-client-email" type="email" maxLength={320} value={form.contactEmail} onChange={(event) => setForm({ ...form, contactEmail: event.target.value })} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="research-client-purpose">Purpose *</Label>
              <Textarea id="research-client-purpose" maxLength={4000} value={form.purpose} onChange={(event) => setForm({ ...form, purpose: event.target.value })} />
            </div>
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">Scopes * (read-only)</legend>
              {RESEARCH_SCOPES.map((scope) => (
                <label key={scope} className="flex items-start gap-2 rounded-md border border-slate-200 p-2 text-sm">
                  <input
                    type="checkbox"
                    className="mt-1"
                    aria-label={RESEARCH_SCOPE_DETAILS[scope].label}
                    checked={form.scopes.includes(scope)}
                    onChange={(event) => toggleScope(scope, event.target.checked)}
                  />
                  <span>
                    <span className="font-medium">{RESEARCH_SCOPE_DETAILS[scope].label}</span>{" "}
                    <code className="text-xs text-slate-500">{scope}</code>
                    <span className="block text-xs text-slate-600">{RESEARCH_SCOPE_DETAILS[scope].description}</span>
                    <span className={`block text-xs ${scope === "ecosystems:read" ? "text-amber-800" : "text-slate-500"}`}>
                      {RESEARCH_SCOPE_DETAILS[scope].availability}
                    </span>
                  </span>
                </label>
              ))}
            </fieldset>
            <div className="space-y-1">
              <Label htmlFor="research-client-expiry">Expiration (optional)</Label>
              <Input id="research-client-expiry" type="datetime-local" value={form.expiresAt} onChange={(event) => setForm({ ...form, expiresAt: event.target.value })} />
              <p className="text-xs text-slate-600">Leave blank for a credential that does not expire automatically.</p>
            </div>
            {formErrors.length > 0 && (
              <ul role="alert" className="list-disc rounded-md border border-red-200 bg-red-50 py-2 pl-6 pr-3 text-sm text-red-900">
                {formErrors.map((error) => <li key={error}>{error}</li>)}
              </ul>
            )}
            <DialogFooter>
              <Button type="button" variant="outline" disabled={submitting} onClick={() => setCreateOpen(false)}>Cancel</Button>
              <Button type="submit" disabled={submitting}>{submitting ? "Generating…" : "Generate Key"}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* One-time reveal. Backdrop/Escape cannot dismiss it; Done discards the secret. */}
      <Dialog open={reveal !== null} onOpenChange={(open) => { if (!open) closeReveal(); }}>
        <DialogContent
          className="sm:max-w-xl"
          onInteractOutside={(event) => event.preventDefault()}
          onEscapeKeyDown={(event) => event.preventDefault()}
          onCloseButtonClick={closeReveal}
        >
          <DialogHeader>
            <DialogTitle>{reveal?.kind === "rotated" ? "New research credential" : "Research credential created"}</DialogTitle>
            <DialogDescription>
              {reveal?.clientName}. Copy this credential now. It will not be shown again.
            </DialogDescription>
          </DialogHeader>
          {reveal && (
            <div className="space-y-2">
              <Label htmlFor="research-credential-value">Credential</Label>
              <Input
                id="research-credential-value"
                readOnly
                value={reveal.credential}
                autoComplete="off"
                spellCheck={false}
                className="font-mono text-xs"
                onFocus={(event) => event.currentTarget.select()}
              />
              <p className="text-xs text-slate-600">
                Send it as <code>Authorization: Bearer &lt;credential&gt;</code>. Never place it in a URL.
                If it is lost, rotate the credential or create a new one.
              </p>
              {copied && <p role="status" className="text-xs text-emerald-700">Copied to clipboard.</p>}
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => void copyCredential()}>
              <Copy className="mr-1 h-4 w-4" aria-hidden="true" />
              Copy
            </Button>
            <Button type="button" onClick={closeReveal}>Done</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Detail */}
      <Dialog open={detailClient !== null} onOpenChange={(open) => { if (!open) setDetailClient(null); }}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>{detailClient?.name}</DialogTitle>
            <DialogDescription>{detailClient?.organization}</DialogDescription>
          </DialogHeader>
          {detailClient && (
            <dl className="grid grid-cols-[9rem_minmax(0,1fr)] gap-x-3 gap-y-2 text-sm">
              <dt className="font-medium text-slate-700">Status</dt>
              <dd><ResearchStatusBadge status={detailClient.effectiveStatus} /></dd>
              <dt className="font-medium text-slate-700">Contact</dt>
              <dd>{detailClient.contactEmail}</dd>
              <dt className="font-medium text-slate-700">Purpose</dt>
              <dd className="whitespace-pre-wrap">{detailClient.purpose}</dd>
              <dt className="font-medium text-slate-700">Scopes</dt>
              <dd className="space-y-1">
                {detailClient.scopes.map((scope) => (
                  <p key={scope}>{RESEARCH_SCOPE_DETAILS[scope].label} <code className="text-xs text-slate-500">{scope}</code></p>
                ))}
              </dd>
              <dt className="font-medium text-slate-700">Token prefix</dt>
              <dd><code className="text-xs">ppcr_{detailClient.tokenPrefix}_…</code></dd>
              <dt className="font-medium text-slate-700">Created</dt>
              <dd>{formatDateTime(detailClient.createdAt)} by {detailClient.createdBy.displayName}</dd>
              <dt className="font-medium text-slate-700">Expires</dt>
              <dd>{formatDateTime(detailClient.expiresAt, "Never")}</dd>
              <dt className="font-medium text-slate-700">Last used</dt>
              <dd>{formatDateTime(detailClient.lastUsedAt, "Never")}</dd>
              {detailClient.revokedAt && (
                <>
                  <dt className="font-medium text-slate-700">Revoked</dt>
                  <dd>
                    {formatDateTime(detailClient.revokedAt)}
                    {detailClient.revokedBy ? ` by ${detailClient.revokedBy.displayName}` : ""}
                    {detailClient.revocationReason ? ` — ${detailClient.revocationReason}` : ""}
                  </dd>
                </>
              )}
              {(detailClient.rotatedFromClientId || detailClient.rotatedToClientId) && (
                <>
                  <dt className="font-medium text-slate-700">Rotation</dt>
                  <dd className="text-xs">
                    {detailClient.rotatedFromClientId && <p>Replaces credential {detailClient.rotatedFromClientId}</p>}
                    {detailClient.rotatedToClientId && <p>Replaced by credential {detailClient.rotatedToClientId}</p>}
                  </dd>
                </>
              )}
            </dl>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setDetailClient(null)}>Close</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Revoke */}
      <AlertDialog open={revokeTarget !== null} onOpenChange={(open) => { if (!open && !actionBusy) setRevokeTarget(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Revoke {revokeTarget?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              Revoking this credential immediately blocks future Research API requests. This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="space-y-1">
            <Label htmlFor="research-revoke-reason">Reason *</Label>
            <Textarea
              id="research-revoke-reason"
              maxLength={1000}
              value={revokeReason}
              onChange={(event) => setRevokeReason(event.target.value)}
            />
            {revokeError && <p role="alert" className="text-sm text-red-700">{revokeError}</p>}
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={actionBusy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={actionBusy}
              onClick={(event) => { event.preventDefault(); void submitRevoke(); }}
            >
              {actionBusy ? "Revoking…" : "Revoke credential"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Rotate */}
      <AlertDialog open={rotateTarget !== null} onOpenChange={(open) => { if (!open && !actionBusy) setRotateTarget(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Rotate {rotateTarget?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              The existing credential will stop working immediately. A new credential will be generated and shown once.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {rotateError && <p role="alert" className="text-sm text-red-700">{rotateError}</p>}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={actionBusy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={actionBusy}
              onClick={(event) => { event.preventDefault(); void submitRotate(); }}
            >
              {actionBusy ? "Rotating…" : "Rotate credential"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Access logs */}
      <Dialog open={logsClient !== null} onOpenChange={(open) => { if (!open) setLogsClient(null); }}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-4xl">
          <DialogHeader>
            <DialogTitle>Access logs — {logsClient?.name}</DialogTitle>
            <DialogDescription>Newest first. Credentials and query strings are never recorded.</DialogDescription>
          </DialogHeader>
          {logsError && <p role="alert" className="text-sm text-red-700">Unable to load access logs: {logsError}</p>}
          {logsLoading ? (
            <p role="status" className="text-sm text-slate-600">Loading access logs…</p>
          ) : logs.length === 0 && !logsError ? (
            <p className="text-sm text-slate-600">No Research API requests have been recorded for this credential.</p>
          ) : (
            <div className="overflow-x-auto">
              <Table aria-label="Research API access logs">
                <TableHeader>
                  <TableRow>
                    <TableHead>Time</TableHead>
                    <TableHead>Request</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Scope</TableHead>
                    <TableHead>Results</TableHead>
                    <TableHead>IP</TableHead>
                    <TableHead>User agent</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {logs.map((log) => (
                    <TableRow key={log.id}>
                      <TableCell className="text-xs">{formatDateTime(log.requestedAt)}</TableCell>
                      <TableCell className="text-xs"><code>{log.method} {log.path}</code></TableCell>
                      <TableCell className="text-xs">{log.statusCode}</TableCell>
                      <TableCell className="text-xs">{log.scope ?? "—"}</TableCell>
                      <TableCell className="text-xs">{log.resultCount ?? "—"}</TableCell>
                      <TableCell className="text-xs">{log.ipAddress ?? "—"}</TableCell>
                      <TableCell className="max-w-[16rem] truncate text-xs" title={log.userAgent ?? undefined}>{log.userAgent ?? "—"}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
          {logsCount > PAGE_SIZE && (
            <ListPagination
              count={logsCount}
              page={logsPage}
              pageSize={PAGE_SIZE}
              hasPrevious={logsHasPrevious}
              hasNext={logsHasNext}
              onPageChange={setLogsPage}
            />
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

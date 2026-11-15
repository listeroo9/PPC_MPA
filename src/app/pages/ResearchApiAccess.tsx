import { useCallback, useEffect, useMemo, useState } from "react";
import { useLoadReveal } from "../components/ds/useLoadReveal";
import { Copy, KeyRound, Plus, RefreshCcw, ScrollText, Ban } from "lucide-react";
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
import { PagedRegion } from "../components/ds/PagedRegion";
import { pagerProps, usePagedList, usePagedView } from "../lib/usePagedList";
import { DataTable, TBody, TableMessageRow, TableSkeletonRows, Td, Th, THead, Tr } from "../components/ds/DataTable";
import { EmptyState } from "../components/ds/EmptyState";
import { Field } from "../components/ds/Field";
import { FormSection } from "../components/ds/FormSection";
import { InlineAlert } from "../components/ds/InlineAlert";
import { PageHeader } from "../components/ds/PageHeader";
import { RowActions, type RowAction } from "../components/ds/RowActions";
import { StatusBadge } from "../components/ds/StatusBadge";
import { Button } from "../components/ui/button";
import {
  Dialog,
  DialogBody,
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
import { Skeleton } from "../components/ui/skeleton";
import { Textarea } from "../components/ui/textarea";

const PAGE_SIZE = 25;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const STATUS_LABELS: Record<ResearchClientEffectiveStatus, string> = {
  active: "Active",
  expired: "Expired",
  revoked: "Revoked",
};

function formatDateTime(value: string | null, empty = "—"): string {
  if (!value) return empty;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

export function ResearchStatusBadge({ status }: { status: ResearchClientEffectiveStatus }) {
  return <StatusBadge status={status} label={STATUS_LABELS[status]} data-research-status={status} />;
}

/** A compact two-line timestamp (date over time) so a date column never forces the table wide. The value itself is unchanged: it is the same instant, exposed via <time>. */
function DateStack({ value, empty = "—" }: { value: string | null; empty?: string }) {
  if (!value) return <>{empty}</>;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return <>{value}</>;
  return (
    <time dateTime={value} className="block">
      <span className="block whitespace-nowrap text-fg">{date.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" })}</span>
      <span className="block whitespace-nowrap text-fg-muted">{date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}</span>
    </time>
  );
}

function ScopeChips({ scopes }: { scopes: ResearchScope[] }) {
  return (
    <div className="flex min-w-0 flex-wrap gap-1">
      {scopes.map((scope) => (
        <span
          key={scope}
          title={`${scope} — ${RESEARCH_SCOPE_DETAILS[scope].availability}`}
          className="max-w-full rounded border border-line-strong bg-surface-raised px-1.5 py-0.5 text-xs text-fg-secondary"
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
  // Server pagination stays. Credential status (active / revoked / rotated) changes, so both lists here are CONSERVATIVE: no cache reuse
  // (`ttlMs: 0`), no prefetch; they keep the rows on screen while the next page loads, join identical in-flight requests and let the latest
  // request win. Create / revoke / rotate call `list.reload()`.
  const list = usePagedList<ResearchApiClient>({
    pageSize: PAGE_SIZE,
    ttlMs: 0,
    fetchPage: ({ page, pageSize, signal }) => listResearchApiClients({ page, pageSize, signal }),
  });
  const clients = useMemo(() => list.data?.results ?? [], [list.data]);
  const count = list.count;
  // placeholders only until the FIRST rows arrive; paging keeps the rows on screen
  const loading = list.data === null && list.error === null;
  const loadReveal = useLoadReveal(loading);
  const loadError = list.error ? getApiErrorMessage(list.error) : null;
  const view = usePagedView(list);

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
  // The access-log list of the open client: a different client is a different query (page 1, cache dropped). Same conservative policy.
  const logsList = usePagedList<ResearchAccessLogEntry>({
    queryKey: logsClient?.id ?? "",
    pageSize: PAGE_SIZE,
    ttlMs: 0,
    fetchPage: ({ page, pageSize, signal }) => logsClient
      ? listResearchApiAccessLogs(logsClient.id, { page, pageSize, signal })
      : Promise.resolve({ count: 0, next: null, previous: null, results: [] }),
  });
  const logs = useMemo(() => (logsClient ? logsList.data?.results ?? [] : []), [logsClient, logsList.data]);
  const logsCount = logsClient ? logsList.count : 0;
  const logsLoading = logsClient !== null && logsList.data === null && logsList.error === null;
  const logsError = logsList.error ? getApiErrorMessage(logsList.error) : null;
  const logsView = usePagedView(logsList);

  const reload = list.reload;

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
    setLogsClient(client);
  };

  /** Secondary actions in the overflow menu; Revoke is separated and still goes through its confirmation dialog. */
  const clientActions = (client: ResearchApiClient): RowAction[] => [
    { label: "Access logs", icon: ScrollText, onSelect: () => openLogs(client) },
    { label: "Rotate", icon: RefreshCcw, disabled: client.effectiveStatus !== "active", onSelect: () => { setRotateError(null); setRotateTarget(client); } },
    { label: "Revoke", icon: Ban, destructive: true, disabled: client.status === "revoked", onSelect: () => { setRevokeReason(""); setRevokeError(null); setRevokeTarget(client); } },
  ];

  const emptyClients = (
    <EmptyState
      icon={KeyRound}
      title="No research clients have been created."
      description="Approved researchers receive a client when they claim their access. You can also create one here for a known research partner."
      action={<Button type="button" size="sm" onClick={openCreate}><Plus aria-hidden="true" />Create Research Client</Button>}
    />
  );

  return (
    <div className="space-y-6">
      <PageHeader
        size="page"
        title="Research API Access"
        description="Manage read-only credentials for approved external research clients."
        actions={(
          <Button type="button" onClick={openCreate}>
            <Plus aria-hidden="true" />
            Create Research Client
          </Button>
        )}
      />

      <InlineAlert tone="info">
        <p>
          MPA metadata, Current/Verified spatial boundary (including GeoJSON), ordinance, reviewed effectiveness
          and verified ecosystem endpoints are available. Researchers download them through the Researcher Portal.
        </p>
      </InlineAlert>

      <section aria-labelledby="research-clients-heading" className="space-y-3">
        <div>
          <h2 id="research-clients-heading" className="text-base font-semibold text-fg">Research clients ({count})</h2>
          <p className="text-sm text-fg-muted">Credentials are shown once at creation or rotation and cannot be retrieved later.</p>
        </div>

        {loadError && (
          <InlineAlert tone="danger" role="alert" motion="enter"><p>Unable to load research clients: {loadError}</p></InlineAlert>
        )}

        <div className="hidden lg:block">
          <DataTable label="Research API clients" tableLabel="Research API clients" paged={view} fit>
            <colgroup>
              <col className="w-[17%]" />
              <col className="w-[5.5rem]" />
              <col className="w-[27%]" />
              <col className="w-[5.75rem]" />
              <col className="w-[5.75rem]" />
              <col className="w-28" />
              <col className="w-[5.75rem]" />
              <col className="w-[7.5rem]" />
            </colgroup>
            <THead>
              <tr>
                <Th>Client</Th>
                <Th>Status</Th>
                <Th>Scopes</Th>
                <Th>Expires</Th>
                <Th>Last used</Th>
                <Th>Token prefix</Th>
                <Th>Created</Th>
                <Th className="text-right">Actions</Th>
              </tr>
            </THead>
            <TBody className={loadReveal}>
              {loading ? (
                <TableSkeletonRows columns={8} rows={4} />
              ) : clients.length === 0 && !loadError ? (
                <TableMessageRow columns={8}>{emptyClients}</TableMessageRow>
              ) : (
                clients.map((client) => (
                  <Tr key={client.id} data-research-client={client.id}>
                    <Td>
                      <p className="break-words font-medium text-fg">{client.name}</p>
                      <p className="break-words text-xs text-fg-muted">{client.organization}</p>
                    </Td>
                    <Td><ResearchStatusBadge status={client.effectiveStatus} /></Td>
                    <Td><ScopeChips scopes={client.scopes} /></Td>
                    <Td className="align-top text-xs text-fg-secondary"><DateStack value={client.expiresAt} empty="Never" /></Td>
                    <Td className="align-top text-xs text-fg-secondary"><DateStack value={client.lastUsedAt} empty="Never" /></Td>
                    <Td className="align-top"><code title={`ppcr_${client.tokenPrefix}_…`} className="block truncate font-mono text-xs">ppcr_{client.tokenPrefix}_…</code></Td>
                    <Td className="align-top text-xs text-fg-secondary"><DateStack value={client.createdAt} /></Td>
                    <Td>
                      <RowActions
                        subject={client.name}
                        primary={<Button type="button" size="sm" variant="secondary" onClick={() => setDetailClient(client)}>View</Button>}
                        items={clientActions(client)}
                      />
                    </Td>
                  </Tr>
                ))
              )}
            </TBody>
          </DataTable>
        </div>

        <div className={`lg:hidden ${loadReveal}`}>
          {loading ? (
            <div role="status" aria-label="Loading research clients" className="space-y-3">
              {[0, 1, 2].map((item) => <Skeleton key={item} className="h-28 w-full" />)}
            </div>
          ) : clients.length === 0 && !loadError ? (
            emptyClients
          ) : (
            <PagedRegion pageKey={view.pageKey} direction={view.direction}>
            <ul className="space-y-3">
              {clients.map((client) => (
                <li key={client.id} data-research-card={client.id} className="space-y-2 rounded-lg border border-line bg-surface p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-medium text-fg">{client.name}</p>
                      <p className="text-xs text-fg-muted">{client.organization}</p>
                    </div>
                    <ResearchStatusBadge status={client.effectiveStatus} />
                  </div>
                  <ScopeChips scopes={client.scopes} />
                  <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-xs sm:grid-cols-4">
                    <div className="min-w-0"><dt className="text-fg-muted">Token prefix</dt><dd><code title={`ppcr_${client.tokenPrefix}_…`} className="block truncate font-mono text-fg">ppcr_{client.tokenPrefix}_…</code></dd></div>
                    <div><dt className="text-fg-muted">Expires</dt><dd><DateStack value={client.expiresAt} empty="Never" /></dd></div>
                    <div><dt className="text-fg-muted">Last used</dt><dd><DateStack value={client.lastUsedAt} empty="Never" /></dd></div>
                    <div><dt className="text-fg-muted">Created</dt><dd><DateStack value={client.createdAt} /></dd></div>
                  </dl>
                  <RowActions
                    subject={client.name}
                    primary={<Button type="button" size="sm" variant="secondary" onClick={() => setDetailClient(client)}>View</Button>}
                    items={clientActions(client)}
                  />
                </li>
              ))}
            </ul>
            </PagedRegion>
          )}
        </div>

        {count > PAGE_SIZE && <ListPagination {...pagerProps(list)} />}
      </section>

      {/* Create */}
      <Dialog open={createOpen} onOpenChange={(open) => { if (!submitting) setCreateOpen(open); }}>
        <DialogContent size="md">
          <DialogHeader>
            <DialogTitle>Create Research Client</DialogTitle>
            <DialogDescription>
              Issues a read-only credential for an approved external research client. The credential is shown once.
            </DialogDescription>
          </DialogHeader>
          <form
            className="flex min-h-0 flex-1 flex-col"
            noValidate
            onSubmit={(event) => { event.preventDefault(); void submitCreate(); }}
          >
            {/* The body and footer sit inside the <form>, so DialogContent's direct-child layout rules do not reach them: the same ones, here. */}
            <DialogBody className="min-h-0 flex-1 space-y-6 overflow-y-auto overscroll-contain px-5 py-5">
              <FormSection id="rc-client" title="Client" as="h3">
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field id="research-client-name" label="Client name" required>
                    <Input id="research-client-name" maxLength={200} value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} />
                  </Field>
                  <Field id="research-client-organization" label="Organization" required>
                    <Input id="research-client-organization" maxLength={255} value={form.organization} onChange={(event) => setForm({ ...form, organization: event.target.value })} />
                  </Field>
                  <Field id="research-client-email" label="Contact email" required className="sm:col-span-2">
                    <Input id="research-client-email" type="email" maxLength={320} value={form.contactEmail} onChange={(event) => setForm({ ...form, contactEmail: event.target.value })} />
                  </Field>
                  <Field id="research-client-purpose" label="Purpose" required className="sm:col-span-2">
                    <Textarea id="research-client-purpose" maxLength={4000} value={form.purpose} onChange={(event) => setForm({ ...form, purpose: event.target.value })} />
                  </Field>
                </div>
              </FormSection>

              <FormSection id="rc-access" title="Access" as="h3">
                <div className="space-y-4">
                  <fieldset className="space-y-2">
                    <legend className="mb-1 text-sm font-medium text-fg">Scopes<span aria-hidden="true" className="ml-0.5 text-danger">*</span> (read-only)</legend>
                    {RESEARCH_SCOPES.map((scope) => (
                      <label key={scope} className="flex cursor-pointer items-start gap-3 rounded-md border border-line p-3 text-sm transition-colors hover:bg-hover has-[:checked]:border-brand has-[:checked]:bg-selected">
                        <input
                          type="checkbox"
                          className="mt-0.5 size-4 accent-[var(--brand)] pointer-coarse:size-5"
                          aria-label={RESEARCH_SCOPE_DETAILS[scope].label}
                          checked={form.scopes.includes(scope)}
                          onChange={(event) => toggleScope(scope, event.target.checked)}
                        />
                        <span className="min-w-0">
                          <span className="font-medium text-fg">{RESEARCH_SCOPE_DETAILS[scope].label}</span>{" "}
                          <code className="font-mono text-xs text-fg-muted">{scope}</code>
                          <span className="block text-xs text-fg-secondary">{RESEARCH_SCOPE_DETAILS[scope].description}</span>
                          <span className="block text-xs text-fg-muted">{RESEARCH_SCOPE_DETAILS[scope].availability}</span>
                        </span>
                      </label>
                    ))}
                  </fieldset>
                  <Field id="research-client-expiry" label="Expiration (optional)" hint="Leave blank for a credential that does not expire automatically.">
                    <Input id="research-client-expiry" type="datetime-local" value={form.expiresAt} onChange={(event) => setForm({ ...form, expiresAt: event.target.value })} aria-describedby="research-client-expiry-hint" />
                  </Field>
                </div>
              </FormSection>

              {formErrors.length > 0 && (
                <InlineAlert tone="danger" role="alert" motion="enter">
                  <ul className="list-disc space-y-0.5 pl-4">
                    {formErrors.map((error) => <li key={error}>{error}</li>)}
                  </ul>
                </InlineAlert>
              )}
            </DialogBody>
            <DialogFooter className="shrink-0 border-t border-line bg-surface px-5 py-3 max-sm:pb-[calc(0.75rem+var(--safe-bottom))]">
              <Button type="button" variant="secondary" disabled={submitting} onClick={() => setCreateOpen(false)}>Cancel</Button>
              <Button type="submit" loading={submitting} disabled={submitting}>{submitting ? "Generating…" : "Generate Key"}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* One-time reveal. Backdrop/Escape cannot dismiss it; Done discards the secret. */}
      <Dialog open={reveal !== null} onOpenChange={(open) => { if (!open) closeReveal(); }}>
        <DialogContent
          size="sm"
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
          <DialogBody>
            {reveal && (
              <div className="space-y-2">
                <Field id="research-credential-value" label="Credential">
                  <Textarea
                    id="research-credential-value"
                    readOnly
                    rows={3}
                    value={reveal.credential}
                    autoComplete="off"
                    spellCheck={false}
                    className="resize-none break-all bg-canvas font-mono text-sm"
                    onFocus={(event) => event.currentTarget.select()}
                  />
                </Field>
                <p className="text-xs text-fg-muted">
                  Send it as <code className="font-mono">Authorization: Bearer &lt;credential&gt;</code>. Never place it in a URL.
                  If it is lost, rotate the credential or create a new one.
                </p>
                <p role="status" className="text-xs text-success">{copied ? "Copied to clipboard." : ""}</p>
              </div>
            )}
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={() => void copyCredential()}>
              <Copy aria-hidden="true" />
              Copy
            </Button>
            <Button type="button" onClick={closeReveal}>Done</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Detail */}
      <Dialog open={detailClient !== null} onOpenChange={(open) => { if (!open) setDetailClient(null); }}>
        <DialogContent size="md">
          <DialogHeader>
            <DialogTitle>{detailClient?.name}</DialogTitle>
            <DialogDescription>{detailClient?.organization}</DialogDescription>
          </DialogHeader>
          <DialogBody>
            {detailClient && (
              <dl className="grid grid-cols-1 gap-x-3 gap-y-1 text-sm sm:grid-cols-[9rem_minmax(0,1fr)] sm:gap-y-2">
                <dt className="font-medium text-fg-secondary">Status</dt>
                <dd><ResearchStatusBadge status={detailClient.effectiveStatus} /></dd>
                <dt className="font-medium text-fg-secondary">Contact</dt>
                <dd className="break-words text-fg">{detailClient.contactEmail}</dd>
                <dt className="font-medium text-fg-secondary">Purpose</dt>
                <dd className="whitespace-pre-wrap text-fg">{detailClient.purpose}</dd>
                <dt className="font-medium text-fg-secondary">Scopes</dt>
                <dd className="space-y-1 text-fg">
                  {detailClient.scopes.map((scope) => (
                    <p key={scope}>{RESEARCH_SCOPE_DETAILS[scope].label} <code className="font-mono text-xs text-fg-muted">{scope}</code></p>
                  ))}
                </dd>
                <dt className="font-medium text-fg-secondary">Token prefix</dt>
                <dd><code className="font-mono text-xs text-fg">ppcr_{detailClient.tokenPrefix}_…</code></dd>
                <dt className="font-medium text-fg-secondary">Created</dt>
                <dd className="text-fg">{formatDateTime(detailClient.createdAt)} by {detailClient.createdBy.displayName}</dd>
                <dt className="font-medium text-fg-secondary">Expires</dt>
                <dd className="text-fg">{formatDateTime(detailClient.expiresAt, "Never")}</dd>
                <dt className="font-medium text-fg-secondary">Last used</dt>
                <dd className="text-fg">{formatDateTime(detailClient.lastUsedAt, "Never")}</dd>
                {detailClient.revokedAt && (
                  <>
                    <dt className="font-medium text-fg-secondary">Revoked</dt>
                    <dd className="text-fg">
                      {formatDateTime(detailClient.revokedAt)}
                      {detailClient.revokedBy ? ` by ${detailClient.revokedBy.displayName}` : ""}
                      {detailClient.revocationReason ? ` — ${detailClient.revocationReason}` : ""}
                    </dd>
                  </>
                )}
                {(detailClient.rotatedFromClientId || detailClient.rotatedToClientId) && (
                  <>
                    <dt className="font-medium text-fg-secondary">Rotation</dt>
                    <dd className="text-xs text-fg-secondary">
                      {detailClient.rotatedFromClientId && <p>Replaces credential {detailClient.rotatedFromClientId}</p>}
                      {detailClient.rotatedToClientId && <p>Replaced by credential {detailClient.rotatedToClientId}</p>}
                    </dd>
                  </>
                )}
              </dl>
            )}
          </DialogBody>
          {/* read-only details: the X, Escape and the backdrop close it; no duplicate Close in a footer */}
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
          <Field id="research-revoke-reason" label="Reason" required error={revokeError}>
            <Textarea
              id="research-revoke-reason"
              maxLength={1000}
              value={revokeReason}
              onChange={(event) => setRevokeReason(event.target.value)}
              aria-invalid={revokeError ? true : undefined}
              aria-describedby={revokeError ? "research-revoke-reason-error" : undefined}
            />
          </Field>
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
          {rotateError && <InlineAlert tone="danger" role="alert" motion="enter"><p>{rotateError}</p></InlineAlert>}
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
        <DialogContent size="lg">
          <DialogHeader>
            <DialogTitle>Access logs — {logsClient?.name}</DialogTitle>
            <DialogDescription>Newest first. Credentials and query strings are never recorded.</DialogDescription>
          </DialogHeader>
          <DialogBody>
            {logsError && <InlineAlert tone="danger" role="alert" motion="enter"><p>Unable to load access logs: {logsError}</p></InlineAlert>}
            {logsLoading ? (
              <div role="status" aria-label="Loading access logs" className="space-y-2">
                {[0, 1, 2, 3].map((row) => <Skeleton key={row} className="h-5 w-full" />)}
              </div>
            ) : logs.length === 0 && !logsError ? (
              <EmptyState title="No Research API requests have been recorded for this credential." />
            ) : (
              <DataTable label="Research API access logs (scrollable)" tableLabel="Research API access logs" paged={logsView}>
                <THead>
                  <tr>
                    <Th>Time</Th>
                    <Th>Request</Th>
                    <Th numeric>Status</Th>
                    <Th>Scope</Th>
                    <Th numeric>Results</Th>
                    <Th>IP</Th>
                    <Th>User agent</Th>
                  </tr>
                </THead>
                <TBody>
                  {logs.map((log) => (
                    <Tr key={log.id}>
                      <Td className="text-xs">{formatDateTime(log.requestedAt)}</Td>
                      <Td className="text-xs"><code className="font-mono">{log.method} {log.path}</code></Td>
                      <Td numeric className="text-xs">{log.statusCode}</Td>
                      <Td className="text-xs">{log.scope ?? "—"}</Td>
                      <Td numeric className="text-xs">{log.resultCount ?? "—"}</Td>
                      <Td className="text-xs">{log.ipAddress ?? "—"}</Td>
                      <Td className="max-w-[16rem] truncate text-xs" title={log.userAgent ?? undefined}>{log.userAgent ?? "—"}</Td>
                    </Tr>
                  ))}
                </TBody>
              </DataTable>
            )}
            {logsCount > PAGE_SIZE && <ListPagination {...pagerProps(logsList)} />}
          </DialogBody>
        </DialogContent>
      </Dialog>
    </div>
  );
}

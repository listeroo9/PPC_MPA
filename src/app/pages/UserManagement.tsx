import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useLoadReveal } from "../components/ds/useLoadReveal";
import { Pencil, UserPlus, KeyRound, ShieldAlert, Trash2, Users, ShieldCheck, UserRound, UserCheck } from "lucide-react";
import { toast } from "sonner";
import { DataTable, TBody, TableMessageRow, TableSkeletonRows, Td, Th, THead, Tr } from "../components/ds/DataTable";
import { EmptyState } from "../components/ds/EmptyState";
import { FilterBar } from "../components/ds/FilterBar";
import { InlineAlert } from "../components/ds/InlineAlert";
import { PageHeader } from "../components/ds/PageHeader";
import { RowActions, type RowAction } from "../components/ds/RowActions";
import { Section } from "../components/ds/Section";
import { Stat, StatStrip } from "../components/ds/Stat";
import { StatusBadge } from "../components/ds/StatusBadge";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "../components/ui/alert-dialog";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import { AuthorityCredentialsFields } from "../components/AuthorityCredentialsFields";
import { PasswordInput } from "../components/PasswordInput";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../components/ui/select";
import { getApiErrorMessage } from "../api/errors";
import {
  createUser,
  canEmergencyRecoverAdmin,
  emergencyRecoverAdmin,
  listUsers,
  permanentlyDeleteUser,
  resetUserPassword,
  updateUser,
  type AccountRole,
  type AccountStatus,
  type ManagedUser,
} from "../api/identity";
import { PASSWORD_HINT, passwordProblems } from "../lib/passwordPolicy";
import { accountOperationMessage, adminTargetNeedsAuthority, createNeedsAuthority, emergencyRecoveryMessage, isAuthorityCode, updateNeedsAuthority } from "../lib/adminAuthority";
import { useAuth } from "../contexts/AuthContext";
import { ListPagination } from "../components/ListPagination";
import { pagerProps, usePagedList, usePagedView } from "../lib/usePagedList";

type UserForm = {
  displayName: string;
  email: string;
  role: AccountRole;
  status: AccountStatus;
  initialPassword: string;
};

const roleLabel = (role: AccountRole) => role === "admin" ? "Admin" : "Staff";
const statusLabel = (status: AccountStatus) => status[0].toUpperCase() + status.slice(1);
const formatDate = (date: string | null) => date ? new Date(date).toLocaleString() : "Never";
const initials = (name: string) => name.split(/\s+/).filter(Boolean).map((part) => part[0]).join("").toUpperCase().slice(0, 2);

export default function UserManagement() {
  const { user: currentUser } = useAuth();
  const [search, setSearch] = useState("");
  const [roleFilter, setRoleFilter] = useState<"all" | AccountRole>("all");
  const [statusFilter, setStatusFilter] = useState<"all" | AccountStatus>("all");
  const pageSize = 25;
  // Server pagination stays; accounts are read-mostly, so pages are cached briefly and the neighbours prefetched. Every mutation below calls
  // `list.reload()` (which drops the cache), and a filter/search change is a different query (cache dropped, back to page 1).
  const list = usePagedList<ManagedUser>({
    queryKey: JSON.stringify([search, roleFilter, statusFilter]),
    pageSize,
    ttlMs: 45_000,
    prefetch: { next: true, previous: true },
    fetchPage: ({ page, pageSize: size, signal }) => listUsers({
      page,
      pageSize: size,
      ordering: "display_name",
      search,
      role: roleFilter === "all" ? undefined : roleFilter,
      status: statusFilter === "all" ? undefined : statusFilter,
      signal,
    }),
  });
  const users = useMemo(() => list.data?.results ?? [], [list.data]);
  const userCount = list.count;
  // loading placeholders only until the FIRST rows arrive (or after a filter change); paging keeps the rows that are on screen
  const isLoading = list.data === null && list.error === null;
  const error = list.error ? getApiErrorMessage(list.error) : "";
  const reveal = useLoadReveal(isLoading);
  const view = usePagedView(list);
  const [selected, setSelected] = useState<ManagedUser | null>(null);
  // a reload refreshes the selected account from the new rows
  useEffect(() => {
    if (list.data) setSelected((previous) => previous ? list.data!.results.find((candidate) => candidate.userId === previous.userId) ?? null : null);
  }, [list.data]);
  const [editUser, setEditUser] = useState<ManagedUser | null>(null);
  const [resetTarget, setResetTarget] = useState<ManagedUser | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ManagedUser | null>(null);
  const [deleteCurrentPassword, setDeleteCurrentPassword] = useState("");
  const [deleteError, setDeleteError] = useState("");
  const [emergencyTarget, setEmergencyTarget] = useState<ManagedUser | null>(null);
  const [emergencyCurrentPassword, setEmergencyCurrentPassword] = useState("");
  const [emergencyRecoveryKey, setEmergencyRecoveryKey] = useState("");
  const [emergencyConfirmed, setEmergencyConfirmed] = useState(false);
  const [emergencyCode, setEmergencyCode] = useState("");
  const [emergencyError, setEmergencyError] = useState("");
  const [discardEmergencyOpen, setDiscardEmergencyOpen] = useState(false);
  const [recoveryResult, setRecoveryResult] = useState<{
    target: ManagedUser;
    temporaryPassword: string;
  } | null>(null);
  const [recoveryAcknowledged, setRecoveryAcknowledged] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [formError, setFormError] = useState("");
  const [newUser, setNewUser] = useState<UserForm>({
    displayName: "",
    email: "",
    role: "staff",
    status: "active",
    initialPassword: "",
  });
  const [editForm, setEditForm] = useState({
    displayName: "",
    email: "",
    role: "staff" as AccountRole,
    status: "active" as AccountStatus,
  });
  const [temporaryPassword, setTemporaryPassword] = useState("");
  const [confirmTemporaryPassword, setConfirmTemporaryPassword] = useState("");
  // Protected Authority credentials (password + 6-digit code) for Admin-to-Admin operations: one set, used by whichever dialog is open.
  // React state only: cleared whenever every account dialog is closed and after any failed request.
  const [authPassword, setAuthPassword] = useState("");
  const [authCode, setAuthCode] = useState("");
  const isHolder = currentUser?.authority === "active";
  const clearAuthority = () => {
    setAuthPassword("");
    setAuthCode("");
  };
  const clearPasswordResetState = () => {
    setTemporaryPassword("");
    setConfirmTemporaryPassword("");
    clearAuthority();
  };

  const closePasswordReset = () => {
    setResetTarget(null);
    setFormError("");
    clearPasswordResetState();
  };

  const closeDeleteDialog = () => {
    setDeleteTarget(null);
    setDeleteCurrentPassword("");
    setDeleteError("");
  };

  const clearEmergencyCredentials = () => {
    setEmergencyCurrentPassword("");
    setEmergencyRecoveryKey("");
    setEmergencyConfirmed(false);
    setEmergencyCode("");
  };

  const closeEmergencyDialog = () => {
    setEmergencyTarget(null);
    setEmergencyError("");
    setDiscardEmergencyOpen(false);
    clearEmergencyCredentials();
  };

  const requestEmergencyDialogClose = () => {
    if (isSaving) return;
    if (emergencyCurrentPassword || emergencyRecoveryKey) {
      setDiscardEmergencyOpen(true);
      return;
    }
    closeEmergencyDialog();
  };

  const closeRecoveryResult = () => {
    setRecoveryResult(null);
    setRecoveryAcknowledged(false);
  };

  const requestRecoveryResultClose = () => {
    if (recoveryAcknowledged) closeRecoveryResult();
  };

  const reloadUsers = async () => { list.reload(); };

  const anyAccountDialogOpen = addOpen || Boolean(editUser) || Boolean(resetTarget) || Boolean(deleteTarget);
  useEffect(() => {
    if (!anyAccountDialogOpen) { setAuthPassword(""); setAuthCode(""); }
  }, [anyAccountDialogOpen]);

  const createNeeds = createNeedsAuthority(newUser.role);
  const editNeeds = editUser ? updateNeedsAuthority(editUser, editForm, currentUser?.id) : false;
  const resetNeeds = resetTarget ? adminTargetNeedsAuthority(resetTarget, currentUser?.id) : false;
  const deleteNeeds = deleteTarget ? adminTargetNeedsAuthority(deleteTarget, currentUser?.id) : false;
  const AUTHORITY_INCOMPLETE = "Enter your password and the 6-digit code from your authenticator app.";

  const visibleUsers = users;

  const saveNewUser = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError("");
    if (!newUser.displayName.trim() || !newUser.email.trim() || !newUser.initialPassword) {
      setFormError("Name, email, and initial password are required.");
      return;
    }
    const initialPasswordProblems = passwordProblems(newUser.initialPassword);
    if (initialPasswordProblems.length > 0) {
      setFormError(initialPasswordProblems.join(" "));
      return;
    }
    if (createNeeds && (!authPassword || !isAuthorityCode(authCode))) {
      setFormError(AUTHORITY_INCOMPLETE);
      return;
    }
    setIsSaving(true);
    try {
      const created = await createUser({
        ...newUser,
        displayName: newUser.displayName.trim(),
        email: newUser.email.trim(),
        ...(createNeeds ? { authority: { password: authPassword, code: authCode.trim() } } : {}),
      });
      clearAuthority();
      setAddOpen(false);
      setNewUser({ displayName: "", email: "", role: "staff", status: "active", initialPassword: "" });
      await reloadUsers();
      setSelected(created);
      toast.success("Account created.");
    } catch (saveError) {
      const message = accountOperationMessage(saveError);
      if (createNeeds) clearAuthority(); // a code is single-use; ask for a fresh one
      setFormError(message);
      toast.error(message);
    } finally {
      setIsSaving(false);
    }
  };

  const openEdit = (candidate: ManagedUser) => {
    setEditUser(candidate);
    setEditForm({
      displayName: candidate.displayName,
      email: candidate.email,
      role: candidate.role,
      status: candidate.status,
    });
    setFormError("");
  };

  const saveEdit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!editUser) return;
    setFormError("");
    if (editNeeds && (!authPassword || !isAuthorityCode(authCode))) {
      setFormError(AUTHORITY_INCOMPLETE);
      return;
    }
    setIsSaving(true);
    try {
      const updated = await updateUser(editUser.userId, {
        displayName: editForm.displayName.trim(),
        email: editForm.email.trim(),
        role: editForm.role,
        status: editForm.status,
        ...(editNeeds ? { authority: { password: authPassword, code: authCode.trim() } } : {}),
      });
      clearAuthority();
      setEditUser(null);
      setSelected(updated);
      await reloadUsers();
      toast.success(
        updated.emailVerified
          ? "Account updated."
          : "Account updated. Email ownership verification is required before production MFA.",
      );
    } catch (saveError) {
      const message = accountOperationMessage(saveError);
      if (editNeeds) clearAuthority();
      setFormError(message);
      toast.error(message);
    } finally {
      setIsSaving(false);
    }
  };

  const savePermanentDelete = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!deleteTarget) return;
    setDeleteError("");
    if (deleteNeeds && !isAuthorityCode(authCode)) {
      setDeleteError("Enter the 6-digit code from your authenticator app.");
      return;
    }
    setIsSaving(true);
    try {
      await permanentlyDeleteUser(deleteTarget.userId, {
        currentPassword: deleteCurrentPassword,
        ...(deleteNeeds ? { authorityCode: authCode.trim() } : {}),
      });
      closeDeleteDialog();
      setSelected(null);
      await reloadUsers();
      toast.success("Account removed. Its history was kept.");
    } catch (deleteError) {
      setDeleteCurrentPassword("");
      setAuthCode("");
      const message = accountOperationMessage(deleteError);
      setDeleteError(message);
      toast.error(message);
    } finally {
      setIsSaving(false);
    }
  };

  const savePasswordReset = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!resetTarget) return;
    setFormError("");
    const temporaryPasswordProblems = passwordProblems(temporaryPassword);
    if (temporaryPasswordProblems.length > 0) {
      setFormError(temporaryPasswordProblems.join(" "));
      return;
    }
    if (temporaryPassword !== confirmTemporaryPassword) {
      setFormError("Temporary password confirmation does not match.");
      return;
    }
    if (resetNeeds && (!authPassword || !isAuthorityCode(authCode))) {
      setFormError(AUTHORITY_INCOMPLETE);
      return;
    }
    setIsSaving(true);
    try {
      const updated = await resetUserPassword(resetTarget.userId, {
        temporaryPassword,
        confirmTemporaryPassword,
        ...(resetNeeds ? { authority: { password: authPassword, code: authCode.trim() } } : {}),
      });
      closePasswordReset();
      setSelected(updated);
      await reloadUsers();
      toast.success("Temporary password assigned. The account holder must change it after logging in.");
    } catch (resetError) {
      const message = accountOperationMessage(resetError);
      setFormError(message);
      if (resetNeeds) clearAuthority();
      toast.error(message);
    } finally {
      setIsSaving(false);
    }
  };

  const saveEmergencyRecovery = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!emergencyTarget) return;
    setEmergencyError("");
    if (!emergencyConfirmed) {
      setEmergencyError("Confirm the target Admin account before continuing.");
      clearEmergencyCredentials();
      return;
    }
    if (!isAuthorityCode(emergencyCode)) {
      setEmergencyError("Enter the 6-digit code from your authenticator app.");
      return;
    }
    setIsSaving(true);
    try {
      const result = await emergencyRecoverAdmin(emergencyTarget.userId, {
        currentPassword: emergencyCurrentPassword,
        recoveryKey: emergencyRecoveryKey,
        confirmTarget: emergencyConfirmed,
        authorityCode: emergencyCode.trim(),
      });
      closeEmergencyDialog();
      await reloadUsers();
      setSelected(result.target);
      setRecoveryResult({
        target: result.target,
        temporaryPassword: result.temporary_password,
      });
      setRecoveryAcknowledged(false);
      toast.success("Emergency recovery completed. The target account remains suspended.");
    } catch (recoveryError) {
      setEmergencyError(emergencyRecoveryMessage(recoveryError));
      clearEmergencyCredentials();
    } finally {
      setIsSaving(false);
    }
  };

  const rowActions = (candidate: ManagedUser): RowAction[] => {
    const actions: RowAction[] = [
      { label: "Edit", icon: Pencil, onSelect: () => openEdit(candidate) },
      {
        label: "Reset password",
        icon: KeyRound,
        disabled: candidate.userId === currentUser?.id,
        onSelect: () => { setFormError(""); clearPasswordResetState(); setResetTarget(candidate); },
      },
    ];
    if (canEmergencyRecoverAdmin(currentUser ? { id: currentUser.id, role: currentUser.role } : null, candidate)) {
      actions.push({
        label: "Emergency recover Admin",
        icon: ShieldAlert,
        destructive: true,
        onSelect: () => {
          clearEmergencyCredentials();
          setEmergencyError("");
          setEmergencyTarget(candidate);
        },
      });
    }
    return actions;
  };

  const filtersActive = search !== "" || roleFilter !== "all" || statusFilter !== "all";

  return (
    <div className="space-y-6">
      <PageHeader
        size="page"
        title="User Management"
        description="Manage backend Admin and Staff accounts."
        actions={(
          <Button onClick={() => { setFormError(""); setAddOpen(true); }}>
            <UserPlus aria-hidden="true" />Add User
          </Button>
        )}
        summary={(
          <StatStrip label="Account counts" embedded>
            <Stat label="Matching users" icon={Users} value={userCount} />
            <Stat label="Active Admins on this page" icon={ShieldCheck} value={users.filter((candidate) => candidate.role === "admin" && candidate.status === "active").length} />
            <Stat label="Staff on this page" icon={UserRound} value={users.filter((candidate) => candidate.role === "staff").length} />
            <Stat label="Active users on this page" icon={UserCheck} value={users.filter((candidate) => candidate.status === "active").length} tone="success" />
          </StatStrip>
        )}
      />

      <FilterBar
        search={{ label: "Search users", placeholder: "Search by name or email", value: search, onChange: (value) => { setSearch(value) } }}
        resetVisible={filtersActive}
        onReset={() => { setSearch(""); setRoleFilter("all"); setStatusFilter("all") }}
      >
        <Select value={roleFilter} onValueChange={(value) => { setRoleFilter(value as "all" | AccountRole) }}>
          <SelectTrigger aria-label="Filter by role" className="w-full sm:w-40"><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value="all">All roles</SelectItem><SelectItem value="admin">Admin</SelectItem><SelectItem value="staff">Staff</SelectItem></SelectContent>
        </Select>
        <Select value={statusFilter} onValueChange={(value) => { setStatusFilter(value as "all" | AccountStatus) }}>
          <SelectTrigger aria-label="Filter by status" className="w-full sm:w-44"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All statuses</SelectItem>
            <SelectItem value="active">Active</SelectItem>
            <SelectItem value="inactive">Inactive</SelectItem>
            <SelectItem value="suspended">Suspended</SelectItem>
          </SelectContent>
        </Select>
      </FilterBar>

      {error && <InlineAlert tone="danger" role="alert" motion="enter"><p>{error}</p></InlineAlert>}
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <section aria-labelledby="accounts-heading" className="min-w-0 space-y-3">
          <div>
            <h2 id="accounts-heading" className="text-base font-semibold text-fg">Internal accounts</h2>
            <p className="text-sm text-fg-muted">{userCount} matching account{userCount === 1 ? "" : "s"}.</p>
          </div>
          <DataTable label="Internal accounts (scrollable)" tableLabel="Internal accounts" paged={view}>
            <THead>
              <tr>
                <Th>Account</Th>
                <Th>Role</Th>
                <Th>Status</Th>
                <Th>Email</Th>
                <Th className="text-right">Actions</Th>
              </tr>
            </THead>
            <TBody className={reveal}>
              {isLoading ? <TableSkeletonRows columns={5} rows={5} />
                : visibleUsers.length === 0 ? (
                  <TableMessageRow columns={5}>
                    <EmptyState icon={Users} title={userCount ? "No users on this page." : "No backend accounts match the selected filters."} description={filtersActive ? "Try clearing the filters." : undefined} />
                  </TableMessageRow>
                ) : visibleUsers.map((candidate) => (
                  <Tr key={candidate.userId} selected={selected?.userId === candidate.userId}>
                    <Td>
                      <div className="flex items-center gap-3">
                        <span aria-hidden="true" className="flex size-9 shrink-0 items-center justify-center rounded-full border border-line-strong bg-surface-raised text-sm font-semibold text-fg">{initials(candidate.displayName)}</span>
                        <div className="min-w-0">
                          <p className="max-w-[16rem] truncate font-medium text-fg">{candidate.displayName}</p>
                          <p className="max-w-[16rem] truncate text-xs text-fg-muted">{candidate.email}</p>
                        </div>
                      </div>
                    </Td>
                    <Td><Badge variant={candidate.role === "admin" ? "info" : "neutral"}>{roleLabel(candidate.role)}</Badge></Td>
                    <Td><StatusBadge status={candidate.status} /></Td>
                    <Td><Badge variant={candidate.emailVerified ? "success" : "neutral"}>{candidate.emailVerified ? "Email verified" : "Email unverified"}</Badge></Td>
                    <Td>
                      <RowActions
                        subject={candidate.displayName}
                        primary={<Button size="sm" variant="secondary" onClick={() => setSelected(candidate)} aria-label={`View ${candidate.displayName}`}>View</Button>}
                        items={rowActions(candidate)}
                      />
                    </Td>
                  </Tr>
                ))}
            </TBody>
          </DataTable>
          <ListPagination {...pagerProps(list)} />
        </section>

        <Section
          variant="framed"
          title="User details"
          description={selected ? "Account data from the backend." : "Select an account to inspect it."}
          className="h-fit"
        >
          {selected ? <div className="space-y-4">
            <div className="flex items-center gap-3">
              <span aria-hidden="true" className="flex size-12 shrink-0 items-center justify-center rounded-full border border-line-strong bg-surface-raised font-semibold text-fg">{initials(selected.displayName)}</span>
              <div className="min-w-0"><p className="truncate font-semibold text-fg">{selected.displayName}</p><p className="truncate text-sm text-fg-muted">{selected.email}</p></div>
            </div>
            <div className="space-y-2 text-sm text-fg">
              <p><span className="text-fg-muted">Role:</span> {roleLabel(selected.role)}</p>
              <p className="flex items-center gap-2"><span className="text-fg-muted">Status:</span> <StatusBadge status={selected.status} /></p>
              <p>
                <span className="text-fg-muted">Email ownership:</span>{" "}
                {selected.emailVerified
                  ? `Verified ${formatDate(selected.emailVerifiedAt)}`
                  : "Unverified"}
              </p>
              <p><span className="text-fg-muted">Last login:</span> {formatDate(selected.lastLoginAt)}</p>
              <p><span className="text-fg-muted">Created:</span> {formatDate(selected.createdAt)}</p>
              <p className="break-all text-xs text-fg-muted">ID: {selected.userId}</p>
            </div>
            <InlineAlert tone="info">
              <p>Changing an email address clears its verification and active challenges. Role changes revoke sessions. Inactive and suspended accounts cannot log in.</p>
            </InlineAlert>
            <Button
              type="button"
              variant="destructive"
              className="w-full"
              disabled={selected.userId === currentUser?.id}
              onClick={() => {
                setDeleteCurrentPassword("");
                setDeleteError("");
                setDeleteTarget(selected);
              }}
            >
              <Trash2 aria-hidden="true" />Delete Account
            </Button>
            {selected.userId === currentUser?.id && (
              <p className="text-xs text-fg-muted">You cannot delete your own account.</p>
            )}
          </div> : <p className="text-sm text-fg-muted">Select an account from the list.</p>}
        </Section>
      </div>

      <Dialog open={addOpen} onOpenChange={setAddOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Create account</DialogTitle><DialogDescription>New accounts remain email-unverified until the owner completes verification.</DialogDescription></DialogHeader>
          <form onSubmit={saveNewUser} className="space-y-4">
            <div className="space-y-2"><Label htmlFor="new-display-name">Display name<span aria-hidden="true" className="ml-0.5 text-danger">*</span></Label><Input id="new-display-name" value={newUser.displayName} onChange={(event) => setNewUser({ ...newUser, displayName: event.target.value })} maxLength={200} required /></div>
            <div className="space-y-2"><Label htmlFor="new-email">Email<span aria-hidden="true" className="ml-0.5 text-danger">*</span></Label><Input id="new-email" type="email" value={newUser.email} onChange={(event) => setNewUser({ ...newUser, email: event.target.value })} maxLength={320} required /></div>
            <div className="space-y-2"><Label>Role</Label><Select value={newUser.role} onValueChange={(role) => setNewUser({ ...newUser, role: role as AccountRole })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="admin">Admin</SelectItem><SelectItem value="staff">Staff</SelectItem></SelectContent></Select></div>
            <div className="space-y-2"><Label htmlFor="initial-password">Initial password<span aria-hidden="true" className="ml-0.5 text-danger">*</span></Label><PasswordInput id="initial-password" autoComplete="new-password" value={newUser.initialPassword} onChange={(event) => setNewUser({ ...newUser, initialPassword: event.target.value })} aria-describedby="initial-password-hint" minLength={8} required /><p id="initial-password-hint" className="text-xs text-fg-muted">{PASSWORD_HINT}</p></div>
            {createNeeds && <AuthorityCredentialsFields idPrefix="create" what="Creating an Admin account" isHolder={isHolder} password={authPassword} code={authCode} onPasswordChange={setAuthPassword} onCodeChange={setAuthCode} disabled={isSaving} />}
            {formError && <InlineAlert tone="danger" role="alert" motion="enter"><p>{formError}</p></InlineAlert>}
            <DialogFooter><Button type="button" variant="secondary" onClick={() => setAddOpen(false)}>Cancel</Button><Button type="submit" disabled={isSaving || (createNeeds && !isHolder)}>{isSaving ? "Creating..." : "Create account"}</Button></DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(editUser)} onOpenChange={(open) => { if (!open) setEditUser(null); }}>
        <DialogContent>
          <DialogHeader><DialogTitle>Edit account</DialogTitle><DialogDescription>Changing an email address requires the owner to verify the new address. Changes are checked by the backend.</DialogDescription></DialogHeader>
          {editUser && <form onSubmit={saveEdit} className="space-y-4">
            <div className="space-y-2"><Label htmlFor="edit-display-name">Display name<span aria-hidden="true" className="ml-0.5 text-danger">*</span></Label><Input id="edit-display-name" value={editForm.displayName} onChange={(event) => setEditForm({ ...editForm, displayName: event.target.value })} maxLength={200} required /></div>
            <div className="space-y-2"><Label htmlFor="edit-email">Email<span aria-hidden="true" className="ml-0.5 text-danger">*</span></Label><Input id="edit-email" type="email" value={editForm.email} onChange={(event) => setEditForm({ ...editForm, email: event.target.value })} maxLength={320} required /></div>
            <div className="space-y-2"><Label>Role</Label><Select value={editForm.role} disabled={editUser.userId === currentUser?.id} onValueChange={(role) => setEditForm({ ...editForm, role: role as AccountRole })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="admin">Admin</SelectItem><SelectItem value="staff">Staff</SelectItem></SelectContent></Select></div>
            <div className="space-y-2"><Label>Status</Label><Select value={editForm.status} disabled={editUser.userId === currentUser?.id} onValueChange={(status) => setEditForm({ ...editForm, status: status as AccountStatus })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="active">Active</SelectItem><SelectItem value="inactive">Inactive</SelectItem><SelectItem value="suspended">Suspended</SelectItem></SelectContent></Select></div>
            {editNeeds && <AuthorityCredentialsFields idPrefix="edit" what="This change to an Administrator account" isHolder={isHolder} password={authPassword} code={authCode} onPasswordChange={setAuthPassword} onCodeChange={setAuthCode} disabled={isSaving} />}
            {formError && <InlineAlert tone="danger" role="alert" motion="enter"><p>{formError}</p></InlineAlert>}
            <DialogFooter><Button type="button" variant="secondary" onClick={() => setEditUser(null)}>Cancel</Button><Button type="submit" disabled={isSaving || (editNeeds && !isHolder)}>{isSaving ? "Saving..." : "Save changes"}</Button></DialogFooter>
          </form>}
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(resetTarget)} onOpenChange={(open) => { if (!open) closePasswordReset(); }}>
        <DialogContent>
          <DialogHeader><DialogTitle>Reset account password</DialogTitle><DialogDescription>
            {resetNeeds
              ? "Resetting another Administrator's password is a Protected Authority action. Set a temporary password, then confirm with your password and authenticator code."
              : `Set a temporary password for ${resetTarget?.displayName}. They must change it after logging in.`}
          </DialogDescription></DialogHeader>
          <form onSubmit={savePasswordReset} className="space-y-4">
            <div className="space-y-2"><Label htmlFor="temporary-password">Temporary password<span aria-hidden="true" className="ml-0.5 text-danger">*</span></Label><PasswordInput id="temporary-password" autoComplete="new-password" value={temporaryPassword} onChange={(event) => setTemporaryPassword(event.target.value)} aria-describedby="temporary-password-hint" minLength={8} required /><p id="temporary-password-hint" className="text-xs text-fg-muted">{PASSWORD_HINT}</p></div>
            <div className="space-y-2"><Label htmlFor="confirm-temporary-password">Confirm temporary password<span aria-hidden="true" className="ml-0.5 text-danger">*</span></Label><PasswordInput id="confirm-temporary-password" autoComplete="new-password" value={confirmTemporaryPassword} onChange={(event) => setConfirmTemporaryPassword(event.target.value)} minLength={8} required /></div>
            {resetNeeds && <AuthorityCredentialsFields idPrefix="reset" what="Resetting an Administrator's password" isHolder={isHolder} password={authPassword} code={authCode} onPasswordChange={setAuthPassword} onCodeChange={setAuthCode} disabled={isSaving} />}
            {formError && <InlineAlert tone="danger" role="alert" motion="enter"><p>{formError}</p></InlineAlert>}
            <DialogFooter><Button type="button" variant="secondary" onClick={closePasswordReset}>Cancel</Button><Button type="submit" disabled={isSaving || (resetNeeds && !isHolder)}>{isSaving ? "Resetting..." : "Reset password"}</Button></DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog
        open={Boolean(emergencyTarget)}
        onOpenChange={(open) => { if (!open) requestEmergencyDialogClose(); }}
      >
        <DialogContent
          onInteractOutside={(event) => event.preventDefault()}
          onEscapeKeyDown={(event) => event.preventDefault()}
          onCloseButtonClick={requestEmergencyDialogClose}
        >
          <DialogHeader>
            <DialogTitle>Emergency Recover Admin</DialogTitle>
            <DialogDescription>
              This will suspend {emergencyTarget?.displayName}, revoke all sessions, and reset the password.
              The account must remain suspended until the owner is independently verified and existing
              access tokens have expired. An Admin must
              reactivate it before the temporary password can be used, and the owner must then change it.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={saveEmergencyRecovery} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="emergency-current-password">Current Admin password<span aria-hidden="true" className="ml-0.5 text-danger">*</span></Label>
              <PasswordInput
                id="emergency-current-password"
                autoComplete="off"
                value={emergencyCurrentPassword}
                onChange={(event) => setEmergencyCurrentPassword(event.target.value)}
                required
                visibilityButtonClassName="text-fg-secondary hover:bg-hover hover:text-fg"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="emergency-recovery-key">Emergency Recovery Key<span aria-hidden="true" className="ml-0.5 text-danger">*</span></Label>
              <PasswordInput
                id="emergency-recovery-key"
                autoComplete="off"
                visibilityLabel="recovery key"
                visibilityButtonClassName="text-fg-secondary hover:bg-hover hover:text-fg"
                value={emergencyRecoveryKey}
                onChange={(event) => setEmergencyRecoveryKey(event.target.value)}
                required
              />
            </div>
            <AuthorityCredentialsFields idPrefix="emergency" what="Emergency recovery" isHolder={isHolder} password={emergencyCurrentPassword} code={emergencyCode} onPasswordChange={setEmergencyCurrentPassword} onCodeChange={setEmergencyCode} showPassword={false} disabled={isSaving} />
            <label className="flex items-start gap-2 text-sm text-danger">
              <Input
                type="checkbox"
                className="mt-1 h-4 w-4"
                checked={emergencyConfirmed}
                onChange={(event) => setEmergencyConfirmed(event.target.checked)}
              />
              I confirm emergency recovery of {emergencyTarget?.displayName}.
            </label>
            {emergencyError && <InlineAlert tone="danger" role="alert" motion="enter"><p>{emergencyError}</p></InlineAlert>}
            <DialogFooter>
              <Button type="button" variant="secondary" onClick={requestEmergencyDialogClose}>Cancel</Button>
              <Button type="submit" variant="destructive" disabled={isSaving || !emergencyConfirmed || !isHolder}>
                {isSaving ? "Recovering..." : "Suspend and recover Admin"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open && !isSaving) closeDeleteDialog();
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete Account Permanently</DialogTitle>
            <DialogDescription>
              This account will lose access permanently: it can no longer sign in and cannot be restored.
              Everything it did (records, approvals, assessments, audit history) is kept and still shows who did it.
              This cannot be undone. Enter your own current Admin password to continue.
            </DialogDescription>
          </DialogHeader>
          {deleteTarget && (
            <form onSubmit={savePermanentDelete} className="space-y-4">
              <InlineAlert tone="danger">
                <p className="font-semibold break-all">{deleteTarget.email}</p>
                <p>Role: {roleLabel(deleteTarget.role)}</p>
                <p>Status: {statusLabel(deleteTarget.status)}</p>
              </InlineAlert>
              <div className="space-y-2">
                <Label htmlFor="delete-current-admin-password">Enter your current Admin password<span aria-hidden="true" className="ml-0.5 text-danger">*</span></Label>
                <PasswordInput
                  id="delete-current-admin-password"
                  autoComplete="current-password"
                  value={deleteCurrentPassword}
                  onChange={(event) => setDeleteCurrentPassword(event.target.value)}
                  required
                />
              </div>
              {deleteNeeds && <AuthorityCredentialsFields idPrefix="delete" what="Deleting an Administrator" isHolder={isHolder} password={deleteCurrentPassword} code={authCode} onPasswordChange={setDeleteCurrentPassword} onCodeChange={setAuthCode} showPassword={false} disabled={isSaving} />}
              {deleteError && <InlineAlert tone="danger" role="alert" motion="enter"><p>{deleteError}</p></InlineAlert>}
              <DialogFooter>
                <Button type="button" variant="secondary" onClick={closeDeleteDialog} disabled={isSaving}>Cancel</Button>
                <Button
                  type="submit"
                  variant="destructive"
                  disabled={isSaving || !deleteCurrentPassword || (deleteNeeds && (!isHolder || !isAuthorityCode(authCode)))}
                >
                  {isSaving ? "Deleting..." : "Permanently delete"}
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={discardEmergencyOpen}
        onOpenChange={setDiscardEmergencyOpen}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Discard recovery information?</AlertDialogTitle>
            <AlertDialogDescription>
              The entered password and recovery key will be cleared.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Continue Editing</AlertDialogCancel>
            <Button
              type="button"
              variant="destructive"
              onClick={closeEmergencyDialog}
            >
              Discard
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog
        open={Boolean(recoveryResult)}
        onOpenChange={(open) => { if (!open) requestRecoveryResultClose(); }}
      >
        <DialogContent
          onInteractOutside={(event) => event.preventDefault()}
          onEscapeKeyDown={(event) => event.preventDefault()}
          closeButtonDisabled={!recoveryAcknowledged}
          onCloseButtonClick={closeRecoveryResult}
        >
          <DialogHeader>
            <DialogTitle>Temporary password generated</DialogTitle>
            <DialogDescription>
              This temporary password is shown only once. The target Admin is currently suspended and
              cannot use it until the account is deliberately reactivated. After reactivation, the target
              will be required to change this password.
            </DialogDescription>
          </DialogHeader>
          <div className="rounded-lg border border-warning-line bg-warning-bg p-4">
            <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-warning">
              Shown once; it cannot be retrieved after closing
            </p>
            <code className="break-all font-mono text-sm text-fg">
              {recoveryResult?.temporaryPassword}
            </code>
          </div>
          <label className="flex items-start gap-2 text-sm text-fg">
            <Input
              type="checkbox"
              className="mt-1 h-4 w-4"
              checked={recoveryAcknowledged}
              onChange={(event) => setRecoveryAcknowledged(event.target.checked)}
            />
            I have securely saved or transferred the temporary password.
          </label>
          <DialogFooter>
            <Button
              type="button"
              disabled={!recoveryAcknowledged}
              onClick={closeRecoveryResult}
            >
              Done
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

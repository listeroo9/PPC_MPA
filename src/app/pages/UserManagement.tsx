import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Pencil, Search, UserPlus, UserRound, KeyRound, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../components/ui/card";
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
import { useAuth } from "../contexts/AuthContext";
import { ListPagination } from "../components/ListPagination";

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
  const [users, setUsers] = useState<ManagedUser[]>([]);
  const [userCount, setUserCount] = useState(0);
  const [page, setPage] = useState(1);
  const [hasPrevious, setHasPrevious] = useState(false);
  const [hasNext, setHasNext] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [roleFilter, setRoleFilter] = useState<"all" | AccountRole>("all");
  const [statusFilter, setStatusFilter] = useState<"all" | AccountStatus>("all");
  const [selected, setSelected] = useState<ManagedUser | null>(null);
  const [editUser, setEditUser] = useState<ManagedUser | null>(null);
  const [resetTarget, setResetTarget] = useState<ManagedUser | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ManagedUser | null>(null);
  const [deleteCurrentPassword, setDeleteCurrentPassword] = useState("");
  const [deleteError, setDeleteError] = useState("");
  const [emergencyTarget, setEmergencyTarget] = useState<ManagedUser | null>(null);
  const [emergencyCurrentPassword, setEmergencyCurrentPassword] = useState("");
  const [emergencyRecoveryKey, setEmergencyRecoveryKey] = useState("");
  const [emergencyConfirmed, setEmergencyConfirmed] = useState(false);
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
  const [resetCurrentPassword, setResetCurrentPassword] = useState("");
  const [resetRecoveryKey, setResetRecoveryKey] = useState("");
  const pageSize = 25;

  const clearPasswordResetState = () => {
    setTemporaryPassword("");
    setConfirmTemporaryPassword("");
    setResetCurrentPassword("");
    setResetRecoveryKey("");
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

  const reloadUsers = useCallback(async (signal?: AbortSignal) => {
    setError("");
    setIsLoading(true);
    try {
      const response = await listUsers({
        page,
        pageSize,
        ordering: "display_name",
        search,
        role: roleFilter === "all" ? undefined : roleFilter,
        status: statusFilter === "all" ? undefined : statusFilter,
      });
      if (signal?.aborted) return;
      const currentUsers = response.results;
      setUsers(currentUsers);
      setUserCount(response.count);
      setHasPrevious(response.previous !== null);
      setHasNext(response.next !== null);
      setSelected((previous) => previous
        ? currentUsers.find((candidate) => candidate.userId === previous.userId) ?? null
        : null);
    } catch (loadError) {
      if (!signal?.aborted) {
        setUsers([]);
        setUserCount(0);
        setError(getApiErrorMessage(loadError));
      }
    } finally {
      if (!signal?.aborted) setIsLoading(false);
    }
  }, [page, pageSize, roleFilter, search, statusFilter]);

  useEffect(() => {
    const controller = new AbortController();
    void reloadUsers(controller.signal);
    return () => controller.abort();
  }, [reloadUsers]);

  const visibleUsers = users;

  const saveNewUser = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError("");
    if (!newUser.displayName.trim() || !newUser.email.trim() || !newUser.initialPassword) {
      setFormError("Name, email, and initial password are required.");
      return;
    }
    setIsSaving(true);
    try {
      const created = await createUser({
        ...newUser,
        displayName: newUser.displayName.trim(),
        email: newUser.email.trim(),
      });
      setAddOpen(false);
      setNewUser({ displayName: "", email: "", role: "staff", status: "active", initialPassword: "" });
      await reloadUsers();
      setSelected(created);
      toast.success("Account created.");
    } catch (saveError) {
      const message = getApiErrorMessage(saveError);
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
    setIsSaving(true);
    try {
      const updated = await updateUser(editUser.userId, {
        displayName: editForm.displayName.trim(),
        email: editForm.email.trim(),
        role: editForm.role,
        status: editForm.status,
      });
      setEditUser(null);
      setSelected(updated);
      await reloadUsers();
      toast.success(
        updated.emailVerified
          ? "Account updated."
          : "Account updated. Email ownership verification is required before production MFA.",
      );
    } catch (saveError) {
      const message = getApiErrorMessage(saveError);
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
    setIsSaving(true);
    try {
      await permanentlyDeleteUser(deleteTarget.userId, {
        currentPassword: deleteCurrentPassword,
      });
      closeDeleteDialog();
      setSelected(null);
      await reloadUsers();
      toast.success("Account permanently deleted.");
    } catch (deleteError) {
      setDeleteCurrentPassword("");
      const message = getApiErrorMessage(deleteError);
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
    if (temporaryPassword.length < 8) {
      setFormError("Temporary password must be at least 8 characters long.");
      return;
    }
    if (temporaryPassword !== confirmTemporaryPassword) {
      setFormError("Temporary password confirmation does not match.");
      return;
    }
    setIsSaving(true);
    try {
      const updated = await resetUserPassword(resetTarget.userId, {
        temporaryPassword,
        confirmTemporaryPassword,
        ...(resetTarget.role === "admin"
          ? {
            currentPassword: resetCurrentPassword,
            recoveryKey: resetRecoveryKey,
          }
          : {}),
      });
      closePasswordReset();
      setSelected(updated);
      await reloadUsers();
      toast.success("Temporary password assigned. The account holder must change it after signing in.");
    } catch (resetError) {
      const message = getApiErrorMessage(resetError);
      setFormError(message);
      if (resetTarget.role === "admin") {
        setResetCurrentPassword("");
        setResetRecoveryKey("");
      }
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
    setIsSaving(true);
    try {
      const result = await emergencyRecoverAdmin(emergencyTarget.userId, {
        currentPassword: emergencyCurrentPassword,
        recoveryKey: emergencyRecoveryKey,
        confirmTarget: emergencyConfirmed,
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
      setEmergencyError(getApiErrorMessage(recoveryError));
      clearEmergencyCredentials();
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="mx-auto w-full max-w-7xl space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-teal-700">Administration</p>
          <h1 className="mt-2 text-3xl font-semibold tracking-tight text-slate-950">User Management</h1>
          <p className="mt-2 text-sm text-slate-600">Manage backend Admin and Staff accounts.</p>
        </div>
        <Button onClick={() => { setFormError(""); setAddOpen(true); }}>
          <UserPlus className="mr-2 h-4 w-4" />Add User
        </Button>
      </header>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card><CardContent className="p-5"><p className="text-xs uppercase tracking-wide text-slate-500">Matching users</p><p className="mt-2 text-3xl font-semibold">{userCount}</p></CardContent></Card>
        <Card><CardContent className="p-5"><p className="text-xs uppercase tracking-wide text-slate-500">Active Admins on this page</p><p className="mt-2 text-3xl font-semibold">{users.filter((candidate) => candidate.role === "admin" && candidate.status === "active").length}</p></CardContent></Card>
        <Card><CardContent className="p-5"><p className="text-xs uppercase tracking-wide text-slate-500">Staff on this page</p><p className="mt-2 text-3xl font-semibold">{users.filter((candidate) => candidate.role === "staff").length}</p></CardContent></Card>
        <Card><CardContent className="p-5"><p className="text-xs uppercase tracking-wide text-slate-500">Active users on this page</p><p className="mt-2 text-3xl font-semibold">{users.filter((candidate) => candidate.status === "active").length}</p></CardContent></Card>
      </div>

      <Card>
        <CardContent className="grid gap-3 p-4 md:grid-cols-[1fr_180px_180px]">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <Input className="pl-9" value={search} onChange={(event) => { setSearch(event.target.value); setPage(1); }} placeholder="Search by name or email" aria-label="Search users" />
          </div>
          <Select value={roleFilter} onValueChange={(value) => { setRoleFilter(value as "all" | AccountRole); setPage(1); }}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="all">All roles</SelectItem><SelectItem value="admin">Admin</SelectItem><SelectItem value="staff">Staff</SelectItem></SelectContent>
          </Select>
          <Select value={statusFilter} onValueChange={(value) => { setStatusFilter(value as "all" | AccountStatus); setPage(1); }}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All statuses</SelectItem>
              <SelectItem value="active">Active</SelectItem>
              <SelectItem value="inactive">Inactive</SelectItem>
              <SelectItem value="suspended">Suspended</SelectItem>
            </SelectContent>
          </Select>
        </CardContent>
      </Card>

      {error && <p className="text-sm text-red-700" role="alert">{error}</p>}
      <div className="grid gap-6 lg:grid-cols-[1.3fr_0.7fr]">
        <Card>
          <CardHeader>
            <CardTitle>Internal accounts</CardTitle>
            <CardDescription>{userCount} matching account{userCount === 1 ? "" : "s"}.</CardDescription>
          </CardHeader>
          <CardContent>
            {isLoading ? <p className="py-10 text-center text-sm text-slate-500">Loading accounts...</p>
              : visibleUsers.length === 0 ? <p className="py-10 text-center text-sm text-slate-500">{userCount ? "No users on this page." : "No backend accounts match the selected filters."}</p>
                : <div className="space-y-3">
                  {visibleUsers.map((candidate) => (
                    <div key={candidate.userId} className="flex flex-wrap items-center gap-3 rounded-md border border-slate-200 p-4">
                      <div className="flex h-10 w-10 items-center justify-center rounded-full bg-teal-700 text-sm font-semibold text-white">{initials(candidate.displayName)}</div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-medium text-slate-950">{candidate.displayName}</p>
                        <p className="truncate text-sm text-slate-500">{candidate.email}</p>
                      </div>
                      <Badge variant={candidate.role === "admin" ? "default" : "secondary"}>{roleLabel(candidate.role)}</Badge>
                      <Badge variant={candidate.status === "active" ? "outline" : "destructive"}>{candidate.status}</Badge>
                      <Badge variant={candidate.emailVerified ? "outline" : "secondary"}>
                        {candidate.emailVerified ? "Email verified" : "Email unverified"}
                      </Badge>
                      <div className="flex gap-2">
                        <Button size="sm" variant="ghost" onClick={() => setSelected(candidate)} aria-label={`View ${candidate.displayName}`}><UserRound className="h-4 w-4" /></Button>
                        <Button size="sm" variant="outline" onClick={() => openEdit(candidate)} aria-label={`Edit ${candidate.displayName}`}><Pencil className="h-4 w-4" /></Button>
                        <Button size="sm" variant="outline" disabled={candidate.userId === currentUser?.id} onClick={() => { setFormError(""); clearPasswordResetState(); setResetTarget(candidate); }} aria-label={`Reset password for ${candidate.displayName}`}><KeyRound className="h-4 w-4" /></Button>
                        {canEmergencyRecoverAdmin(
                          currentUser ? { id: currentUser.id, role: currentUser.role } : null,
                          candidate,
                        ) && <Button
                          size="sm"
                          variant="destructive"
                          onClick={() => {
                            clearEmergencyCredentials();
                            setEmergencyError("");
                            setEmergencyTarget(candidate);
                          }}
                          aria-label={`Emergency recover Admin ${candidate.displayName}`}
                        >
                          Emergency Recover Admin
                        </Button>}
                      </div>
                    </div>
                  ))}
                </div>}
            <ListPagination count={userCount} page={page} pageSize={pageSize} hasPrevious={hasPrevious} hasNext={hasNext} onPageChange={setPage} />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>User details</CardTitle>
            <CardDescription>{selected ? "Account data from the backend." : "Select an account to inspect it."}</CardDescription>
          </CardHeader>
          <CardContent>
            {selected ? <div className="space-y-4">
              <div className="flex items-center gap-3">
                <div className="flex h-12 w-12 items-center justify-center rounded-full bg-teal-700 font-semibold text-white">{initials(selected.displayName)}</div>
                <div><p className="font-semibold">{selected.displayName}</p><p className="text-sm text-slate-500">{selected.email}</p></div>
              </div>
              <div className="space-y-2 text-sm">
                <p><span className="text-slate-500">Role:</span> {roleLabel(selected.role)}</p>
                <p><span className="text-slate-500">Status:</span> {selected.status}</p>
                <p>
                  <span className="text-slate-500">Email ownership:</span>{" "}
                  {selected.emailVerified
                    ? `Verified ${formatDate(selected.emailVerifiedAt)}`
                    : "Unverified"}
                </p>
                <p><span className="text-slate-500">Last login:</span> {formatDate(selected.lastLoginAt)}</p>
                <p><span className="text-slate-500">Created:</span> {formatDate(selected.createdAt)}</p>
                <p className="break-all text-xs text-slate-400">ID: {selected.userId}</p>
              </div>
              <div className="rounded-md border border-slate-200 p-3 text-xs text-slate-600">
                Changing an email address clears its verification and active challenges. Role changes revoke sessions. Inactive and suspended accounts cannot sign in.
              </div>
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
                <Trash2 className="mr-2 h-4 w-4" />Delete Account
              </Button>
              {selected.userId === currentUser?.id && (
                <p className="text-xs text-slate-500">You cannot delete your own account.</p>
              )}
            </div> : <p className="text-sm text-slate-500">Select an account from the list.</p>}
          </CardContent>
        </Card>
      </div>

      <Dialog open={addOpen} onOpenChange={setAddOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Create account</DialogTitle><DialogDescription>New accounts remain email-unverified until the owner completes verification.</DialogDescription></DialogHeader>
          <form onSubmit={saveNewUser} className="space-y-4">
            <div className="space-y-2"><Label htmlFor="new-display-name">Display name</Label><Input id="new-display-name" value={newUser.displayName} onChange={(event) => setNewUser({ ...newUser, displayName: event.target.value })} maxLength={200} required /></div>
            <div className="space-y-2"><Label htmlFor="new-email">Email</Label><Input id="new-email" type="email" value={newUser.email} onChange={(event) => setNewUser({ ...newUser, email: event.target.value })} maxLength={320} required /></div>
            <div className="space-y-2"><Label>Role</Label><Select value={newUser.role} onValueChange={(role) => setNewUser({ ...newUser, role: role as AccountRole })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="admin">Admin</SelectItem><SelectItem value="staff">Staff</SelectItem></SelectContent></Select></div>
            <div className="space-y-2"><Label htmlFor="initial-password">Initial password</Label><PasswordInput id="initial-password" autoComplete="new-password" value={newUser.initialPassword} onChange={(event) => setNewUser({ ...newUser, initialPassword: event.target.value })} minLength={8} required /><p className="text-xs text-slate-500">At least 8 characters.</p></div>
            {formError && <p className="text-sm text-red-700" role="alert">{formError}</p>}
            <DialogFooter><Button type="button" variant="outline" onClick={() => setAddOpen(false)}>Cancel</Button><Button type="submit" disabled={isSaving}>{isSaving ? "Creating..." : "Create account"}</Button></DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(editUser)} onOpenChange={(open) => { if (!open) setEditUser(null); }}>
        <DialogContent>
          <DialogHeader><DialogTitle>Edit account</DialogTitle><DialogDescription>Changing an email address requires the owner to verify the new address. Changes are checked by the backend.</DialogDescription></DialogHeader>
          {editUser && <form onSubmit={saveEdit} className="space-y-4">
            <div className="space-y-2"><Label htmlFor="edit-display-name">Display name</Label><Input id="edit-display-name" value={editForm.displayName} onChange={(event) => setEditForm({ ...editForm, displayName: event.target.value })} maxLength={200} required /></div>
            <div className="space-y-2"><Label htmlFor="edit-email">Email</Label><Input id="edit-email" type="email" value={editForm.email} onChange={(event) => setEditForm({ ...editForm, email: event.target.value })} maxLength={320} required /></div>
            <div className="space-y-2"><Label>Role</Label><Select value={editForm.role} disabled={editUser.userId === currentUser?.id} onValueChange={(role) => setEditForm({ ...editForm, role: role as AccountRole })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="admin">Admin</SelectItem><SelectItem value="staff">Staff</SelectItem></SelectContent></Select></div>
            <div className="space-y-2"><Label>Status</Label><Select value={editForm.status} disabled={editUser.userId === currentUser?.id} onValueChange={(status) => setEditForm({ ...editForm, status: status as AccountStatus })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="active">Active</SelectItem><SelectItem value="inactive">Inactive</SelectItem><SelectItem value="suspended">Suspended</SelectItem></SelectContent></Select></div>
            {formError && <p className="text-sm text-red-700" role="alert">{formError}</p>}
            <DialogFooter><Button type="button" variant="outline" onClick={() => setEditUser(null)}>Cancel</Button><Button type="submit" disabled={isSaving}>{isSaving ? "Saving..." : "Save changes"}</Button></DialogFooter>
          </form>}
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(resetTarget)} onOpenChange={(open) => { if (!open) closePasswordReset(); }}>
        <DialogContent>
          <DialogHeader><DialogTitle>Reset account password</DialogTitle><DialogDescription>
            {resetTarget?.role === "admin"
              ? "Resetting another Administrator requires your current password and the Admin Recovery Key."
              : `Set a temporary password for ${resetTarget?.displayName}. They must change it after signing in.`}
          </DialogDescription></DialogHeader>
          <form onSubmit={savePasswordReset} className="space-y-4">
            <div className="space-y-2"><Label htmlFor="temporary-password">Temporary password</Label><PasswordInput id="temporary-password" autoComplete="new-password" value={temporaryPassword} onChange={(event) => setTemporaryPassword(event.target.value)} minLength={8} required /></div>
            <div className="space-y-2"><Label htmlFor="confirm-temporary-password">Confirm temporary password</Label><PasswordInput id="confirm-temporary-password" autoComplete="new-password" value={confirmTemporaryPassword} onChange={(event) => setConfirmTemporaryPassword(event.target.value)} minLength={8} required /></div>
            {resetTarget?.role === "admin" && <>
              <div className="space-y-2"><Label htmlFor="reset-current-admin-password">Current Admin password</Label><PasswordInput id="reset-current-admin-password" autoComplete="current-password" visibilityButtonClassName="text-slate-300 hover:bg-slate-700/70 hover:text-white" value={resetCurrentPassword} onChange={(event) => setResetCurrentPassword(event.target.value)} required /></div>
              <div className="space-y-2"><Label htmlFor="reset-admin-recovery-key">Admin Recovery Key</Label><PasswordInput id="reset-admin-recovery-key" autoComplete="off" visibilityLabel="recovery key" visibilityButtonClassName="text-slate-300 hover:bg-slate-700/70 hover:text-white" value={resetRecoveryKey} onChange={(event) => setResetRecoveryKey(event.target.value)} required /></div>
            </>}
            {formError && <p className="text-sm text-red-700" role="alert">{formError}</p>}
            <DialogFooter><Button type="button" variant="outline" onClick={closePasswordReset}>Cancel</Button><Button type="submit" disabled={isSaving}>{isSaving ? "Resetting..." : "Reset password"}</Button></DialogFooter>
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
              <Label htmlFor="emergency-current-password">Current Admin password</Label>
              <PasswordInput
                id="emergency-current-password"
                autoComplete="off"
                value={emergencyCurrentPassword}
                onChange={(event) => setEmergencyCurrentPassword(event.target.value)}
                required
                visibilityButtonClassName="text-slate-300 hover:bg-slate-700/70 hover:text-white"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="emergency-recovery-key">Emergency Recovery Key</Label>
              <PasswordInput
                id="emergency-recovery-key"
                autoComplete="off"
                visibilityLabel="recovery key"
                visibilityButtonClassName="text-slate-300 hover:bg-slate-700/70 hover:text-white"
                value={emergencyRecoveryKey}
                onChange={(event) => setEmergencyRecoveryKey(event.target.value)}
                required
              />
            </div>
            <label className="flex items-start gap-2 text-sm text-red-800">
              <Input
                type="checkbox"
                className="mt-1 h-4 w-4"
                checked={emergencyConfirmed}
                onChange={(event) => setEmergencyConfirmed(event.target.checked)}
              />
              I confirm emergency recovery of {emergencyTarget?.displayName}.
            </label>
            {emergencyError && <p className="text-sm text-red-700" role="alert">{emergencyError}</p>}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={requestEmergencyDialogClose}>Cancel</Button>
              <Button type="submit" variant="destructive" disabled={isSaving || !emergencyConfirmed}>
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
              You are about to permanently delete this account. This action cannot be undone.
              Enter your own current Admin password to continue. Accounts with domain or meaningful
              operational history cannot be deleted; deactivate those accounts instead.
            </DialogDescription>
          </DialogHeader>
          {deleteTarget && (
            <form onSubmit={savePermanentDelete} className="space-y-4">
              <div className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-900">
                <p className="font-semibold break-all">{deleteTarget.email}</p>
                <p className="mt-1">Role: {roleLabel(deleteTarget.role)}</p>
                <p>Status: {statusLabel(deleteTarget.status)}</p>
              </div>
              <div className="space-y-2">
                <Label htmlFor="delete-current-admin-password">Enter your current Admin password</Label>
                <PasswordInput
                  id="delete-current-admin-password"
                  autoComplete="current-password"
                  value={deleteCurrentPassword}
                  onChange={(event) => setDeleteCurrentPassword(event.target.value)}
                  required
                />
              </div>
              {deleteError && <p className="text-sm text-red-700" role="alert">{deleteError}</p>}
              <DialogFooter>
                <Button type="button" variant="outline" onClick={closeDeleteDialog} disabled={isSaving}>Cancel</Button>
                <Button
                  type="submit"
                  variant="destructive"
                  disabled={isSaving || !deleteCurrentPassword}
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
          <div className="rounded-md border border-amber-300 bg-amber-50 p-4">
            <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-amber-900">
              Shown once; it cannot be retrieved after closing
            </p>
            <code className="break-all text-sm text-slate-950">
              {recoveryResult?.temporaryPassword}
            </code>
          </div>
          <label className="flex items-start gap-2 text-sm text-slate-200">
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

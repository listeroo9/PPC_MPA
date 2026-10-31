import { useEffect, useMemo, useState } from "react";
import { CheckCircle2, Pencil, Search, ShieldCheck, UserPlus, UserRound, UserX } from "lucide-react";
import { toast } from "sonner";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../components/ui/alert-dialog";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../components/ui/select";
import { useAuth, type User, type UserRole, type UserStatus } from "../contexts/AuthContext";
import { auditLogUpdatedEvent, loadAuditLogs } from "../services/auditLogger";

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const displayRole = (role: UserRole) => role === "admin" ? "Admin" : "Staff";
const displayStatus = (status?: UserStatus) => status ?? "Active";
const initials = (name: string) => name.split(/\s+/).filter(Boolean).map((part) => part[0]).join("").toUpperCase().slice(0, 2);

export default function UserManagement() {
  const { user: currentUser, managedUsers, createManagedUser, updateManagedUser, setManagedUserStatus } = useAuth();
  const [search, setSearch] = useState("");
  const [roleFilter, setRoleFilter] = useState<"all" | UserRole>("all");
  const [statusFilter, setStatusFilter] = useState<"all" | UserStatus>("all");
  const [selected, setSelected] = useState<User | null>(null);
  const [editOpen, setEditOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [statusTarget, setStatusTarget] = useState<User | null>(null);
  const [activity, setActivity] = useState<{ user: string; action: string; timestamp: string }[]>([]);
  const [form, setForm] = useState({ name: "", email: "", role: "staff" as UserRole });
  const [formError, setFormError] = useState("");

  useEffect(() => {
    const loadActivity = () => setActivity(loadAuditLogs().filter((entry) => ["User Created", "User Updated", "User Disabled", "User Enabled", "User Role Changed"].includes(entry.action)).slice(0, 8));
    loadActivity();
    window.addEventListener(auditLogUpdatedEvent, loadActivity);
    window.addEventListener("storage", loadActivity);
    return () => { window.removeEventListener(auditLogUpdatedEvent, loadActivity); window.removeEventListener("storage", loadActivity); };
  }, []);

  const visibleUsers = useMemo(() => managedUsers.filter((candidate) => {
    const matchesSearch = `${candidate.name} ${candidate.email}`.toLowerCase().includes(search.toLowerCase());
    return matchesSearch && (roleFilter === "all" || candidate.role === roleFilter) && (statusFilter === "all" || displayStatus(candidate.status) === statusFilter);
  }), [managedUsers, search, roleFilter, statusFilter]);
  const activeAdmins = managedUsers.filter((candidate) => candidate.role === "admin" && displayStatus(candidate.status) === "Active").length;
  const openAdd = () => { setForm({ name: "", email: "", role: "staff" }); setFormError(""); setAddOpen(true); };
  const openEdit = (candidate: User) => { setSelected(candidate); setForm({ name: candidate.name, email: candidate.email, role: candidate.role }); setFormError(""); setEditOpen(true); };
  const validate = () => {
    const name = form.name.trim();
    const email = form.email.trim().toLowerCase();
    if (!name) return "Full name is required.";
    if (!emailPattern.test(email)) return "Enter a valid email address.";
    if (form.role !== "admin" && form.role !== "staff") return "Select Admin or Staff.";
    return "";
  };
  const saveNew = () => {
    const error = validate();
    if (error) { setFormError(error); return; }
    const email = form.email.trim().toLowerCase();
    if (managedUsers.some((candidate) => candidate.email.toLowerCase() === email)) { setFormError("An account with this email already exists."); return; }
    const newUser: User = { id: `user-${Date.now()}`, name: form.name.trim(), email, role: form.role, status: "Active" };
    createManagedUser(newUser);
    setAddOpen(false);
    toast.success("User account added to the prototype directory. No production credential was created.");
    setSelected(newUser);
  };
  const saveEdit = () => {
    if (!selected) return;
    const error = validate();
    if (error) { setFormError(error); return; }
    const email = selected.email.toLowerCase();
    if (form.role !== selected.role && form.role !== "admin" && managedUsers.filter((candidate) => candidate.role === "admin" && displayStatus(candidate.status) === "Active").length <= 1) { setFormError("The last active Admin role cannot be removed."); return; }
    updateManagedUser(selected.id, { name: form.name.trim(), role: form.role });
    setSelected({ ...selected, name: form.name.trim(), role: form.role });
    setEditOpen(false);
    toast.success("User account updated.");
  };
  const toggleStatus = () => {
    if (!statusTarget) return;
    const targetStatus = displayStatus(statusTarget.status);
    if (statusTarget.id === currentUser?.id) { toast.error("Your own account cannot be disabled."); setStatusTarget(null); return; }
    if (targetStatus === "Active" && statusTarget.role === "admin" && activeAdmins <= 1) { toast.error("The last active Admin cannot be disabled."); setStatusTarget(null); return; }
    const nextStatus: UserStatus = targetStatus === "Active" ? "Inactive" : "Active";
    setManagedUserStatus(statusTarget.id, nextStatus);
    toast.success(`${displayRole(statusTarget.role)} account ${nextStatus === "Active" ? "enabled" : "disabled"}.`);
    setStatusTarget(null);
  };

  return <div className="mx-auto w-full max-w-7xl space-y-6"><header className="flex flex-wrap items-start justify-between gap-4"><div><p className="text-xs font-semibold uppercase tracking-[0.18em] text-teal-700">Administration</p><h1 className="mt-2 text-3xl font-semibold tracking-tight text-slate-950">User Management</h1><p className="mt-2 text-sm text-slate-600">Manage internal Admin and Staff accounts.</p></div><Button onClick={openAdd}><UserPlus className="mr-2 h-4 w-4" />Add User</Button></header><Card className="border-amber-200 bg-amber-50/60"><CardContent className="p-4 text-sm text-amber-950">This is a local prototype directory. Authentication is controlled by backend accounts; creating a directory entry does not create backend credentials.</CardContent></Card><div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4"><Card><CardContent className="p-5"><p className="text-xs uppercase tracking-wide text-slate-500">Total users</p><p className="mt-2 text-3xl font-semibold">{managedUsers.length}</p></CardContent></Card><Card><CardContent className="p-5"><p className="text-xs uppercase tracking-wide text-slate-500">Admins</p><p className="mt-2 text-3xl font-semibold">{managedUsers.filter((candidate) => candidate.role === "admin").length}</p></CardContent></Card><Card><CardContent className="p-5"><p className="text-xs uppercase tracking-wide text-slate-500">Staff</p><p className="mt-2 text-3xl font-semibold">{managedUsers.filter((candidate) => candidate.role === "staff").length}</p></CardContent></Card><Card><CardContent className="p-5"><p className="text-xs uppercase tracking-wide text-slate-500">Active users</p><p className="mt-2 text-3xl font-semibold">{managedUsers.filter((candidate) => displayStatus(candidate.status) === "Active").length}</p></CardContent></Card></div><Card><CardContent className="grid gap-3 p-4 md:grid-cols-[1fr_180px_180px]"><Input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search by name or email" aria-label="Search users" /><Select value={roleFilter} onValueChange={(value) => setRoleFilter(value as "all" | UserRole)}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">All roles</SelectItem><SelectItem value="admin">Admin</SelectItem><SelectItem value="staff">Staff</SelectItem></SelectContent></Select><Select value={statusFilter} onValueChange={(value) => setStatusFilter(value as "all" | UserStatus)}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">All statuses</SelectItem><SelectItem value="Active">Active</SelectItem><SelectItem value="Inactive">Inactive</SelectItem></SelectContent></Select></CardContent></Card><div className="grid gap-6 lg:grid-cols-[1.3fr_0.7fr]"><Card><CardHeader><CardTitle>Internal accounts</CardTitle><CardDescription>{visibleUsers.length} account{visibleUsers.length === 1 ? "" : "s"} shown.</CardDescription></CardHeader><CardContent>{visibleUsers.length === 0 ? <p className="py-10 text-center text-sm text-slate-500">{managedUsers.length ? "No users match the selected filters." : "No users are available."}</p> : <div className="space-y-3">{visibleUsers.map((candidate) => <div key={candidate.id} className="flex flex-wrap items-center gap-3 rounded-md border border-slate-200 p-4"><Avatar name={candidate.name} avatar={candidate.avatar} /><div className="min-w-0 flex-1"><p className="truncate font-medium text-slate-950">{candidate.name}</p><p className="truncate text-sm text-slate-500">{candidate.email}</p></div><Badge variant={candidate.role === "admin" ? "default" : "secondary"}>{displayRole(candidate.role)}</Badge><Badge variant={displayStatus(candidate.status) === "Active" ? "outline" : "destructive"}>{displayStatus(candidate.status)}</Badge><div className="flex gap-2"><Button size="sm" variant="ghost" onClick={() => setSelected(candidate)} aria-label={`View ${candidate.name}`}>View</Button><Button size="sm" variant="outline" onClick={() => openEdit(candidate)} aria-label={`Edit ${candidate.name}`}><Pencil className="h-4 w-4" /></Button><Button size="sm" variant="outline" disabled={candidate.id === currentUser?.id || (candidate.role === "admin" && displayStatus(candidate.status) === "Active" && activeAdmins <= 1)} onClick={() => setStatusTarget(candidate)} aria-label={`${displayStatus(candidate.status) === "Active" ? "Disable" : "Enable"} ${candidate.name}`}><UserX className="h-4 w-4" /></Button></div></div>)}</div>}</CardContent></Card><div className="space-y-6"><Card><CardHeader><CardTitle>{selected ? "User details" : "User details"}</CardTitle><CardDescription>{selected ? "Stored directory information." : "Select an account to inspect it."}</CardDescription></CardHeader><CardContent>{selected ? <div className="space-y-4"><Avatar name={selected.name} avatar={selected.avatar} large /><div><p className="text-xs uppercase tracking-wide text-slate-500">Name</p><p className="font-medium">{selected.name}</p></div><div><p className="text-xs uppercase tracking-wide text-slate-500">Email</p><p className="break-words font-medium">{selected.email}</p></div><div className="flex gap-2"><Badge>{displayRole(selected.role)}</Badge><Badge variant={displayStatus(selected.status) === "Active" ? "outline" : "destructive"}>{displayStatus(selected.status)}</Badge></div><p className="text-xs text-slate-500">Directory ID: {selected.id}</p></div> : <p className="py-8 text-sm text-slate-500">No account selected.</p>}</CardContent></Card><Card><CardHeader><CardTitle>Recent management activity</CardTitle><CardDescription>Actual User Management audit events.</CardDescription></CardHeader><CardContent>{activity.length ? <div className="space-y-3">{activity.map((entry, index) => <div className="border-l-2 border-teal-600 pl-3" key={`${entry.timestamp}-${index}`}><p className="text-sm font-medium">{entry.action}</p><p className="text-xs text-slate-500">{entry.timestamp} • {entry.user}</p></div>)}</div> : <p className="text-sm text-slate-500">No user-management activity is available.</p>}</CardContent></Card></div></div><Dialog open={addOpen} onOpenChange={setAddOpen}><DialogContent className="w-[calc(100%-2rem)] sm:max-w-md"><DialogHeader><DialogTitle>Add internal account</DialogTitle><DialogDescription>Add a persisted prototype directory record. No password or production credential is created.</DialogDescription></DialogHeader><UserForm form={form} setForm={setForm} error={formError} /><DialogFooter><Button variant="outline" onClick={() => setAddOpen(false)}>Cancel</Button><Button onClick={saveNew}>Add User</Button></DialogFooter></DialogContent></Dialog><Dialog open={editOpen} onOpenChange={setEditOpen}><DialogContent className="w-[calc(100%-2rem)] sm:max-w-md"><DialogHeader><DialogTitle>Edit user account</DialogTitle><DialogDescription>Email remains read-only because it is the login identifier in this prototype.</DialogDescription></DialogHeader><UserForm form={form} setForm={setForm} error={formError} emailReadOnly /><DialogFooter><Button variant="outline" onClick={() => setEditOpen(false)}>Cancel</Button><Button onClick={saveEdit}>Save Changes</Button></DialogFooter></DialogContent></Dialog><AlertDialog open={Boolean(statusTarget)} onOpenChange={(open) => !open && setStatusTarget(null)}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>{statusTarget && displayStatus(statusTarget.status) === "Active" ? "Disable account?" : "Enable account?"}</AlertDialogTitle><AlertDialogDescription>{statusTarget && displayStatus(statusTarget.status) === "Active" ? `${statusTarget.name} will no longer be able to access the authenticated demo system.` : `${statusTarget?.name} will be allowed to access the authenticated demo system again.`}</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel><AlertDialogAction onClick={toggleStatus}>{statusTarget && displayStatus(statusTarget.status) === "Active" ? "Disable Account" : "Enable Account"}</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog></div>;
}
function Avatar({ name, avatar, large = false }: { name: string; avatar?: string; large?: boolean }) {
  return <div className={`${large ? "h-16 w-16 text-xl" : "h-10 w-10 text-sm"} flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-teal-700 font-semibold text-white`}>{avatar ? <img src={avatar} alt={name} className="h-full w-full object-cover" /> : initials(name)}</div>;
}

function UserForm({ form, setForm, error, emailReadOnly = false }: { form: { name: string; email: string; role: UserRole }; setForm: (value: { name: string; email: string; role: UserRole }) => void; error: string; emailReadOnly?: boolean }) {
  return <div className="space-y-4"><div className="space-y-2"><Label htmlFor="user-name">Full name</Label><Input id="user-name" value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} /></div><div className="space-y-2"><Label htmlFor="user-email">Email address</Label><Input id="user-email" type="email" value={form.email} disabled={emailReadOnly} onChange={(event) => setForm({ ...form, email: event.target.value })} /><p className="text-xs text-slate-500">{emailReadOnly ? "Login identity cannot be changed here." : "New entries are directory-only until backend credentials exist."}</p></div><div className="space-y-2"><Label>Role</Label><Select value={form.role} onValueChange={(value) => setForm({ ...form, role: value as UserRole })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="admin">Admin</SelectItem><SelectItem value="staff">Staff</SelectItem></SelectContent></Select></div>{error && <p className="text-sm text-red-600" role="alert">{error}</p>}</div>;
}

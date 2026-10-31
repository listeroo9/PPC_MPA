import { useEffect, useState, type FormEvent } from "react";
import { useAuth } from "../contexts/AuthContext";
import { Avatar, AvatarFallback, AvatarImage } from "../components/ui/avatar";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { InputOTP, InputOTPGroup, InputOTPSlot } from "../components/ui/input-otp";
import { Label } from "../components/ui/label";
import { auditLogUpdatedEvent, loadAuditLogs, type AuditLogEntry } from "../services/auditLogger";
import { Eye, EyeOff, KeyRound, ShieldCheck } from "lucide-react";
import { toast } from "sonner";

const accountActions = new Set(["User Login", "User Profile Updated", "Logout", "Session Expiration"]);

function initials(name: string) {
  return name.split(/\s+/).filter(Boolean).map((part) => part[0]).join("").toUpperCase().slice(0, 2);
}

function roleLabel(role: "admin" | "staff") {
  return role === "admin" ? "Admin" : "Staff";
}

function formatActivityDate(timestamp: string) {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "Date unavailable";
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(date);
}

function activityLabel(action: string) {
  if (action === "User Login") return "Logged in";
  if (action === "User Profile Updated") return "Profile updated";
  if (action === "Session Expiration") return "Session expired";
  if (action === "Logout") return "Logged out";
  return action;
}

export function Profile() {
  const { user } = useAuth();
  const [activities, setActivities] = useState<AuditLogEntry[]>([]);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showCurrentPassword, setShowCurrentPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [isOtpOpen, setIsOtpOpen] = useState(false);
  const [otp, setOtp] = useState("");
  const [generatedOtp, setGeneratedOtp] = useState("");
  const [otpTimer, setOtpTimer] = useState(120);
  const [otpAttempts, setOtpAttempts] = useState(0);
  const [otpError, setOtpError] = useState("");

  useEffect(() => {
    if (!user) {
      setActivities([]);
      return;
    }
    const loadActivity = () => setActivities(loadAuditLogs().filter((entry) => entry.user === user.email && accountActions.has(entry.action)).slice(0, 8));
    loadActivity();
    window.addEventListener(auditLogUpdatedEvent, loadActivity);
    window.addEventListener("storage", loadActivity);
    return () => {
      window.removeEventListener(auditLogUpdatedEvent, loadActivity);
      window.removeEventListener("storage", loadActivity);
    };
  }, [user?.email]);

  useEffect(() => {
    if (!isOtpOpen || otpTimer <= 0) return;
    const timerId = window.setTimeout(() => setOtpTimer((current) => Math.max(current - 1, 0)), 1000);
    return () => window.clearTimeout(timerId);
  }, [isOtpOpen, otpTimer]);

  if (!user) return null;

  const permissions = user.role === "admin"
    ? ["Full access to Map Editor", "Create and edit Ordinances", "Manage all MPA boundaries", "Review staff boundary requests", "Export and generate reports", "View all system data", "Edit ecosystem inventory"]
    : ["Full Map Editor access, including ordinance polygon import", "Send boundary create, update, and delete requests to Admin", "View approved MPA map information and request notifications", "Review citizen reports and field incident logging", "View Ecosystem Inventory and Management Effectiveness"];

  const resetPassword = () => {
    setCurrentPassword("");
    setNewPassword("");
    setConfirmPassword("");
  };

  const startOtp = () => {
    const code = Math.floor(100000 + Math.random() * 900000).toString();
    setGeneratedOtp(code);
    setOtp("");
    setOtpError("");
    setOtpAttempts(0);
    setOtpTimer(120);
    setIsOtpOpen(true);
    toast.info(`Prototype OTP: ${code}`);
  };

  const handlePasswordSave = () => {
    const current = currentPassword.trim();
    const next = newPassword.trim();
    const confirmation = confirmPassword.trim();
    const strongPassword = /^(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{8,}$/;
    if (!current || !next || !confirmation) {
      toast.error("Current password, new password, and confirmation are required.");
      return;
    }
    if (next !== confirmation) {
      toast.error("New password and confirmation must match.");
      return;
    }
    if (next === current) {
      toast.error("New password must be different from the current password.");
      return;
    }
    if (!strongPassword.test(next)) {
      toast.error("New password must be at least 8 characters and include an uppercase letter, a number, and a special character.");
      return;
    }
    startOtp();
  };

  const handleOtpSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (otpTimer <= 0 || !generatedOtp) {
      setGeneratedOtp("");
      setOtpError("This prototype OTP has expired. Request a new code.");
      return;
    }
    if (otp.length !== 6) {
      setOtpError("Enter the 6-digit prototype OTP.");
      return;
    }
    if (otp !== generatedOtp) {
      const attempts = otpAttempts + 1;
      setOtpAttempts(attempts);
      if (attempts >= 3) {
        setGeneratedOtp("");
        setOtpError("Maximum attempts exceeded. Request a new code.");
      } else {
        setOtpError(`Invalid OTP. ${3 - attempts} attempt(s) remaining.`);
      }
      return;
    }
    setIsOtpOpen(false);
    setGeneratedOtp("");
    setOtpError("");
    resetPassword();
    toast.success("Password change workflow simulated. Production password changes will be handled by the backend authentication service.");
  };

  const handleOtpOpenChange = (open: boolean) => {
    setIsOtpOpen(open);
    if (!open) {
      setGeneratedOtp("");
      setOtp("");
      setOtpError("");
    }
  };

  return <div className="mx-auto w-full max-w-5xl space-y-6">
    <header><p className="text-xs font-semibold uppercase tracking-[0.18em] text-teal-700">Account</p><h1 className="mt-2 text-3xl font-semibold tracking-tight text-slate-950">Profile</h1><p className="mt-2 text-sm text-slate-600">Backend-managed identity and account security.</p></header>

    <Card className="border-slate-200"><CardContent className="flex flex-col gap-5 p-5 sm:flex-row sm:items-center"><Avatar className="h-20 w-20 shrink-0 border border-slate-200"><AvatarImage src={user.avatar} alt={user.name} /><AvatarFallback className="bg-teal-700 text-xl text-white">{initials(user.name)}</AvatarFallback></Avatar><div className="min-w-0 flex-1"><h2 className="truncate text-xl font-semibold text-slate-950">{user.name}</h2><p className="mt-1 break-words text-sm text-slate-600">{user.email}</p><Badge className="mt-3 bg-slate-900 text-white hover:bg-slate-900"><ShieldCheck className="mr-1 h-3.5 w-3.5" />{roleLabel(user.role)}</Badge></div><div className="text-left text-xs text-slate-500 sm:text-right"><p>Authenticated account</p><p className="mt-1">ID: {user.id}</p></div></CardContent></Card>

    <div className="grid gap-6 lg:grid-cols-[1.15fr_0.85fr]">
      <div className="space-y-6">
        <Card><CardHeader><CardTitle>Personal Information</CardTitle><CardDescription>Identity and role are provided by the authentication service.</CardDescription></CardHeader><CardContent className="space-y-5"><div className="space-y-2"><Label>Full name</Label><p className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-700">{user.name}</p></div><div className="space-y-2"><Label>Email address</Label><p className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-700">{user.email}</p></div><div className="space-y-2"><Label>Role</Label><p className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-700">{roleLabel(user.role)}</p><p className="text-xs text-slate-500">Role is assigned by the administrator.</p></div></CardContent></Card>

        <Card><CardHeader><CardTitle className="flex items-center gap-2"><KeyRound className="h-4 w-4 text-teal-700" />Security</CardTitle><CardDescription>Password management is currently simulated in this frontend prototype.</CardDescription></CardHeader><CardContent className="space-y-4"><div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm leading-5 text-amber-950">Passwords are not stored or changed by this page. Production password changes require server-side authentication and secure credential storage.</div>{[["current-password", "Current password", currentPassword, setCurrentPassword, showCurrentPassword, setShowCurrentPassword], ["new-password", "New password", newPassword, setNewPassword, showNewPassword, setShowNewPassword], ["confirm-password", "Confirm new password", confirmPassword, setConfirmPassword, showConfirmPassword, setShowConfirmPassword]].map(([id, label, value, setter, visible, setVisible]) => <div className="space-y-2" key={id as string}><Label htmlFor={id as string}>{label as string}</Label><div className="relative"><Input id={id as string} type={visible ? "text" : "password"} value={value as string} onChange={(event) => (setter as (value: string) => void)(event.target.value)} placeholder={label as string} className="pr-11" /><Button type="button" variant="ghost" size="icon" className="absolute right-1 top-1/2 -translate-y-1/2" onClick={() => (setVisible as (value: boolean) => void)(!(visible as boolean))} aria-label={`${visible ? "Hide" : "Show"} ${label}`}><>{visible ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}</></Button></div></div>)}<Button onClick={handlePasswordSave}>Run Prototype Workflow</Button></CardContent></Card>
      </div>

      <div className="space-y-6"><Card><CardHeader><CardTitle>Access &amp; Permissions</CardTitle><CardDescription>{user.role === "admin" ? "Administrative management access" : "Operational staff access"}</CardDescription></CardHeader><CardContent><div className="space-y-2">{permissions.map((permission) => <div className="flex items-start gap-2 rounded-md bg-slate-50 p-3 text-sm text-slate-700" key={permission}><ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-teal-700" />{permission}</div>)}</div></CardContent></Card><Card><CardHeader><CardTitle>Recent Account Activity</CardTitle><CardDescription>Authentication and profile events recorded for this account.</CardDescription></CardHeader><CardContent>{activities.length ? <div className="space-y-3">{activities.map((activity) => <div className="border-l-2 border-teal-600 pl-3" key={activity.id}><p className="text-sm font-medium text-slate-900">{activityLabel(activity.action)}</p><p className="mt-1 text-xs text-slate-500">{formatActivityDate(activity.timestamp)}{activity.module ? ` • ${activity.module}` : ""}</p></div>)}</div> : <p className="text-sm text-slate-500">No recent account activity is available.</p>}</CardContent></Card></div>
    </div>

    <Dialog open={isOtpOpen} onOpenChange={handleOtpOpenChange}><DialogContent className="w-[calc(100%-2rem)] sm:max-w-md"><DialogHeader><DialogTitle>Prototype OTP Verification</DialogTitle><DialogDescription>This code is generated in the browser for demonstration only. It is not a real SMS or email verification.</DialogDescription></DialogHeader><form onSubmit={handleOtpSubmit} className="space-y-5"><div className="space-y-3"><Label htmlFor="profile-otp">Verification code</Label><div className="flex justify-center"><InputOTP id="profile-otp" maxLength={6} value={otp} onChange={setOtp} autoFocus><InputOTPGroup className="gap-1 sm:gap-2">{Array.from({ length: 6 }).map((_, index) => <InputOTPSlot key={index} index={index} className="h-11 w-9 text-base sm:h-12 sm:w-11" />)}</InputOTPGroup></InputOTP></div><p className="text-center text-sm text-slate-500">{otpTimer > 0 ? `Expires in ${otpTimer} seconds.` : "OTP expired."}</p>{otpError && <p className="text-center text-sm text-red-600" role="alert">{otpError}</p>}</div><div className="flex flex-col gap-2"><Button type="submit" className="w-full">Complete simulated workflow</Button><Button type="button" variant="outline" onClick={startOtp}>Generate new demo code</Button></div></form></DialogContent></Dialog>
  </div>;
}

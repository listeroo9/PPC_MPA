import { useEffect, useState, type FormEvent } from "react";
import { KeyRound, ShieldCheck } from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "../components/ui/avatar";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../components/ui/card";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import { PasswordChangeForm } from "../components/PasswordChangeForm";
import { getMyProfile, updateMyProfile } from "../api/identity";
import { getApiErrorMessage } from "../api/errors";
import { useAuth } from "../contexts/AuthContext";
import { toast } from "sonner";

function initials(name: string) {
  return name.split(/\s+/).filter(Boolean).map((part) => part[0]).join("").toUpperCase().slice(0, 2);
}

function roleLabel(role: "admin" | "staff") {
  return role === "admin" ? "Admin" : "Staff";
}

export function Profile() {
  const { user, setCurrentUser } = useAuth();
  const [displayName, setDisplayName] = useState("");
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    getMyProfile()
      .then((profile) => {
        if (active) setDisplayName(profile.name);
      })
      .catch((loadError: unknown) => {
        if (active) setError(getApiErrorMessage(loadError));
      })
      .finally(() => {
        if (active) setIsLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  if (!user) return null;

  const saveProfile = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const name = displayName.trim();
    if (!name) {
      setError("Display name cannot be empty.");
      return;
    }
    setIsSaving(true);
    setError("");
    try {
      const updatedProfile = await updateMyProfile(name);
      setDisplayName(updatedProfile.name);
      setCurrentUser(updatedProfile);
      toast.success("Profile updated.");
    } catch (saveError) {
      const message = getApiErrorMessage(saveError);
      setError(message);
      toast.error(message);
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="mx-auto w-full max-w-5xl space-y-6">
      <header>
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-teal-700">Account</p>
        <h1 className="mt-2 text-3xl font-semibold tracking-tight text-slate-950">Profile</h1>
        <p className="mt-2 text-sm text-slate-600">View your account and update your display name or password.</p>
      </header>

      <Card className="border-slate-200">
        <CardContent className="flex flex-col gap-5 p-5 sm:flex-row sm:items-center">
          <Avatar className="h-20 w-20 shrink-0 border border-slate-200">
            <AvatarImage alt={user.name} />
            <AvatarFallback className="bg-teal-700 text-xl text-white">{initials(user.name)}</AvatarFallback>
          </Avatar>
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-xl font-semibold text-slate-950">{user.name}</h2>
            <p className="mt-1 break-words text-sm text-slate-600">{user.email}</p>
            <div className="mt-3 flex gap-2">
              <Badge className="bg-slate-900 text-white hover:bg-slate-900">
                <ShieldCheck className="mr-1 h-3.5 w-3.5" />{roleLabel(user.role)}
              </Badge>
              <Badge variant={user.status === "active" ? "outline" : "destructive"}>{user.status}</Badge>
            </div>
          </div>
          <div className="text-left text-xs text-slate-500 sm:text-right">
            <p>Authenticated account</p>
            <p className="mt-1">ID: {user.id}</p>
          </div>
        </CardContent>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Personal Information</CardTitle>
            <CardDescription>Email, role, and status are managed by the backend.</CardDescription>
          </CardHeader>
          <CardContent>
            <form className="space-y-4" onSubmit={saveProfile}>
              <div className="space-y-2">
                <Label htmlFor="profile-display-name">Display name</Label>
                <Input
                  id="profile-display-name"
                  value={displayName}
                  onChange={(event) => setDisplayName(event.target.value)}
                  maxLength={200}
                  disabled={isLoading || isSaving}
                  required
                />
              </div>
              <div className="space-y-2">
                <Label>Email address</Label>
                <p className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-700">{user.email}</p>
              </div>
              <div className="space-y-2">
                <Label>Role and status</Label>
                <p className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-700">{roleLabel(user.role)} · {user.status}</p>
              </div>
              {error && <p className="text-sm text-red-700" role="alert">{error}</p>}
              <Button type="submit" disabled={isLoading || isSaving}>
                {isSaving ? "Saving..." : "Save display name"}
              </Button>
            </form>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2"><KeyRound className="h-4 w-4 text-teal-700" />Security</CardTitle>
            <CardDescription>Change your password using your current credentials.</CardDescription>
          </CardHeader>
          <CardContent>
            <PasswordChangeForm />
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

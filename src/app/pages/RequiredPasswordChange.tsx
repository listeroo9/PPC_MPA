import { PasswordChangeForm } from "../components/PasswordChangeForm";

export function RequiredPasswordChange() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50 p-4">
      <div className="w-full max-w-lg space-y-4">
        <p className="text-center text-sm font-semibold uppercase tracking-wide text-teal-700">
          Account security
        </p>
        <PasswordChangeForm required />
      </div>
    </main>
  );
}

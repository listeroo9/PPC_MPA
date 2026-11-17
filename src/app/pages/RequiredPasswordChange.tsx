import { PasswordChangeForm } from "../components/PasswordChangeForm";

export function RequiredPasswordChange() {
  return (
    <main className="page-wash flex min-h-dvh items-center justify-center p-4 pb-[calc(1rem+var(--safe-bottom))] pt-[calc(1rem+var(--safe-top))] text-fg">
      <div className="w-full max-w-lg space-y-4">
        <p className="text-center text-sm font-semibold uppercase tracking-wide text-link">
          Account security
        </p>
        <PasswordChangeForm required />
      </div>
    </main>
  );
}

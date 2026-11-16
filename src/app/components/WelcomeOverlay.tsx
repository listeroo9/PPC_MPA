import { StartupScene } from "./StartupScene";

/**
 * The one-time authenticated Welcome shown right after a fresh authenticated entry (see lib/welcomeSession.ts for "once"): the shared four-second
 * startup scene (components/StartupScene) with the configured system name and, in the same phase, the greeting. It is a presentation LAYER over the
 * authenticated shell, not a modal and not a route: the shell mounts and loads its data underneath as normal, and the parent makes it `inert` while
 * this is visible. Shows only the system name, the role label and the display name (never the email, the id or any account metadata, and never the
 * public quote).
 */
export function WelcomeOverlay({ name, role, systemName, onDone }: { name: string; role: "Admin" | "Staff"; systemName: string; onDone: () => void }) {
  return (
    <StartupScene
      variant="authenticated"
      name={systemName}
      labelledBy="welcome-greeting"
      onDone={onDone}
      greeting={(
        <>
          <h3 id="welcome-greeting" className="mt-5 text-xl font-semibold leading-tight text-fg-secondary sm:text-2xl">Welcome, {role}</h3>
          {name && <p className="mt-1.5 max-w-full break-words text-base text-fg-muted sm:text-lg" data-welcome-name="">{name}</p>}
        </>
      )}
    />
  );
}

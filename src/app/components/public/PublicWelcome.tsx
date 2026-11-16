import { StartupScene } from "../StartupScene";

/** The public quote. Exactly this text, public welcome only (the authenticated Welcome never shows it). */
export const PUBLIC_WELCOME_QUOTE = "For Better Marine";

/**
 * The one-time public Landing welcome (see lib/publicWelcome.ts for "once per tab"): the shared four-second startup scene (components/StartupScene)
 * with the configured public system name and the quote. The Landing renders and loads underneath, inert, and takes focus back when this leaves.
 * `name` is settings.systemInformation.name, the same source as the public header; it is latched by the scene when its entrance begins.
 */
export function PublicWelcome({ name, onDone }: { name: string; onDone: () => void }) {
  return <StartupScene variant="public" name={name} quote={PUBLIC_WELCOME_QUOTE} lockPage onDone={onDone} />;
}

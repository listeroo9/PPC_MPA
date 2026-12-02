import { privacySections, termsSections, type PolicyContact, type PolicySection } from "../../lib/policyContent";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../ui/dialog";

/**
 * A long, structured policy in a dialog built for reading: the title stays put, the content scrolls inside the dialog (never the page), the
 * size is the same however long the text is (a centered panel on desktop, a full-screen sheet on phones), and the lines are held to a
 * comfortable length (it fills the dialog body, left-aligned with the title, and is only capped at about 86 characters in a wider dialog) with real headings. Read-only: it has no acceptance control (the Login page states the agreement under its Log in button) and closes with the X, Escape or the backdrop.
 */
function PolicyDialog({ open, onOpenChange, title, description, sections, testId }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  sections: PolicySection[];
  testId: string;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md" className="sm:h-[80dvh]" data-testid={testId}>
        <DialogHeader className="text-left">
          <DialogTitle className="text-xl">{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {/* A long scrollable region must be reachable by keyboard: it is a named, focusable region (so arrow keys and Page Down scroll it) and it
            takes the dialog's initial focus. */}
        <DialogBody
          role="region"
          aria-label={`${title} text`}
          tabIndex={0}
          className="[scrollbar-gutter:stable] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand focus-visible:outline-none"
        >
          <div className="max-w-[86ch] space-y-7 text-sm leading-6 text-fg-secondary sm:text-base sm:leading-7">
            {sections.map((section, index) => (
              <section key={section.id} aria-labelledby={`${testId}-${section.id}`} className="space-y-2.5">
                <h3 id={`${testId}-${section.id}`} className="text-base font-semibold leading-snug text-fg sm:text-[1.0625rem]">{index + 1}. {section.title}</h3>
                {section.paragraphs?.map((paragraph) => <p key={paragraph}>{paragraph}</p>)}
                {section.items && (
                  <ul className="list-disc space-y-1.5 pl-5 marker:text-fg-muted">
                    {section.items.map((item) => <li key={item}>{item}</li>)}
                  </ul>
                )}
                {section.closing && <p>{section.closing}</p>}
              </section>
            ))}
          </div>
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}

export function TermsDialog({ open, onOpenChange, contact }: { open: boolean; onOpenChange: (open: boolean) => void; contact: PolicyContact }) {
  return (
    <PolicyDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Terms and Conditions"
      description={`Please read these terms carefully before using the ${contact.systemName}.`}
      sections={termsSections(contact)}
      testId="terms"
    />
  );
}

export function PrivacyDialog({ open, onOpenChange, contact }: { open: boolean; onOpenChange: (open: boolean) => void; contact: PolicyContact }) {
  return (
    <PolicyDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Privacy Policy"
      description="How personal information is handled in this system."
      sections={privacySections(contact)}
      testId="privacy"
    />
  );
}

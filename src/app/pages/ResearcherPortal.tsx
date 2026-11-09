import { Link } from "react-router";
import ResearcherPortalShell from "../components/ResearcherPortalShell";
import { Button } from "../components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../components/ui/card";

const STEPS = [
  "Send a short access request describing your research. An administrator reviews it, so approval is needed.",
  "If approved, you receive a one-time link by email. Opening it takes you to the claim page.",
  "Claim your access there. Your access token is shown once, so copy it and keep it somewhere safe.",
  "Paste the token on the download page to get the data you were approved for.",
];

export default function ResearcherPortal() {
  return (
    <ResearcherPortalShell title="Research data access">
      <p className="mb-6 text-slate-700">
        Researchers can request temporary access to Puerto Princesa Marine Protected Area data. No account is needed.
      </p>
      <div className="mb-8 flex flex-wrap gap-3">
        <Button asChild><Link to="/researchers/request">Request access</Link></Button>
        <Button asChild variant="outline"><Link to="/researchers/data">I have a token — download data</Link></Button>
      </div>
      <Card className="mb-6">
        <CardHeader>
          <CardTitle className="text-lg">How it works</CardTitle>
        </CardHeader>
        <CardContent>
          <ol className="list-decimal space-y-2 pl-5 text-sm text-slate-700">
            {STEPS.map((step) => <li key={step}>{step}</li>)}
          </ol>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle className="text-lg">About your token</CardTitle>
          <CardDescription>Good to know before you start</CardDescription>
        </CardHeader>
        <CardContent>
          <ul className="list-disc space-y-2 pl-5 text-sm text-slate-700">
            <li>Approved access is temporary.</li>
            <li>The token is shown once after you claim your access. Copy it straight away.</li>
            <li>You can reuse the token for as many downloads as you need while your access is active.</li>
            <li>Downloading data does not use up your token.</li>
            <li>When access expires, or an administrator revokes it, the token stops working.</li>
          </ul>
        </CardContent>
      </Card>
    </ResearcherPortalShell>
  );
}

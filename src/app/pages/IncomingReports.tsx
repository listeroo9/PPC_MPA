import { ArrowLeft, FileText } from "lucide-react";
import { useNavigate } from "react-router";
import { Button } from "../components/ui/button";
import { Card, CardContent } from "../components/ui/card";

export default function IncomingReports() {
  const navigate = useNavigate();

  return (
    <div className="space-y-6">
      <Button variant="ghost" size="sm" onClick={() => navigate("/dashboard")} className="gap-2">
        <ArrowLeft className="h-4 w-4" />
        Back to Dashboard
      </Button>
      <Card>
        <CardContent className="py-12 text-center">
          <FileText className="mx-auto h-12 w-12 text-slate-400" />
          <h1 className="mt-4 text-2xl font-semibold text-slate-900">Citizen report review is unavailable</h1>
          <p className="mx-auto mt-2 max-w-xl text-sm text-slate-600">
            Incoming reports were stored only in browser storage. They were not backend records and
            cannot be reviewed or verified here.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}

import { useNavigate } from "react-router";
import { Button } from "../components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../components/ui/card";

export default function OrdinanceApprovalCenter() {
  const navigate = useNavigate();

  return (
    <div className="mx-auto w-full max-w-3xl p-4 md:p-8">
      <Card>
        <CardHeader>
          <CardTitle>Ordinance approvals unavailable</CardTitle>
          <CardDescription>
            Ordinance approval requests are not supported by the backend transaction workflow.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm text-slate-600">
            The browser-only ordinance request prototype has been retired. Supported ordinance changes are managed through the backend ordinance workflow.
          </p>
          <Button type="button" variant="outline" onClick={() => navigate("/dashboard/admin-approvals")}>
            Open supported approval queue
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}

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
            This screen does not read or change legacy localStorage request records. Existing historical values are preserved but are not actionable.
          </p>
          <Button type="button" variant="outline" onClick={() => navigate("/dashboard/admin-approvals")}>
            Open supported approval queue
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}

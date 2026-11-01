import { Card, CardContent, CardHeader, CardTitle } from "../components/ui/card";

export default function StaffManagement() {
  return (
    <div className="min-h-screen bg-gray-50 p-8">
      <div className="mx-auto max-w-3xl">
        <Card>
          <CardHeader>
            <CardTitle>Data Management</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-sm text-slate-600">
              The browser-only generic record and approval prototype has been retired. No records or requests are saved from this page.
            </p>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

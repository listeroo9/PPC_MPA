import { Link } from "react-router";
import { Card, CardContent, CardHeader, CardTitle } from "../components/ui/card";
import { Button } from "../components/ui/button";

export default function PublicData() {
  return (
    <div className="min-h-screen bg-gray-50 p-8">
      <div className="mx-auto max-w-3xl">
        <Card>
          <CardHeader>
            <CardTitle>Conservation Data</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm text-slate-600">
              The browser-only prototype records on this page have been retired. No public conservation records are available through this view.
            </p>
            <Link to="/public/map">
              <Button variant="outline">View Public MPA Map</Button>
            </Link>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

import { useEffect, useMemo, useState } from "react";
import { FileText, RefreshCw, ScrollText, Search } from "lucide-react";
import { useNavigate } from "react-router";
import {
  createOrdinance,
  updateOrdinance,
  type OrdinanceDetail,
  type OrdinanceLegalStatus,
  type OrdinanceWriteInput,
} from "../api/ordinances.ts";
import { getApiErrorMessage } from "../api/errors.ts";
import { BackendOrdinanceReadDetails } from "../components/BackendOrdinanceReadDetails";
import { BackendOrdinanceAdminTools } from "../components/BackendOrdinanceAdminTools";
import { BackendOrdinanceMetadataDialog } from "../components/BackendOrdinanceMetadataDialog";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { useAuth } from "../contexts/AuthContext";
import { useOrdinances } from "../contexts/OrdinanceContext";

type StatusFilter = "all" | OrdinanceLegalStatus;

const statusLabels: Record<OrdinanceLegalStatus, string> = {
  active: "Active",
  amended: "Amended",
  replaced: "Replaced",
  repealed: "Repealed",
};

export function BackendOrdinances() {
  const { user, isAdmin } = useAuth();
  const navigate = useNavigate();
  const {
    ordinances,
    ordinanceCount,
    listLoading,
    listError,
    detailNotFound,
    refreshOrdinances,
    refreshOrdinance,
    refreshRelationships,
    refreshMpaLegalData,
  } = useOrdinances();
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [metadataOpen, setMetadataOpen] = useState(false);
  const [metadataTarget, setMetadataTarget] = useState<OrdinanceDetail | null>(null);
  const [metadataSaving, setMetadataSaving] = useState(false);
  const [metadataError, setMetadataError] = useState<string | null>(null);

  const filters = useMemo(() => ({
    ...(statusFilter === "all" ? {} : { legal_status: statusFilter }),
    ...(search.trim() ? { search: search.trim() } : {}),
  }), [search, statusFilter]);

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void refreshOrdinances(filters, controller.signal);
    }, search.trim() ? 250 : 0);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [filters, refreshOrdinances]);

  if (user && user.role !== "admin" && user.role !== "staff") {
    navigate("/dashboard", { replace: true });
    return null;
  }

  const count = ordinanceCount;
  const legalCounts = ordinances.reduce<Record<OrdinanceLegalStatus, number>>((totals, ordinance) => {
    totals[ordinance.legalStatus] += 1;
    return totals;
  }, { active: 0, amended: 0, replaced: 0, repealed: 0 });

  const openDetails = (id: string) => {
    setSelectedId(id);
    setDetailOpen(true);
  };

  return (
    <div className="space-y-6">
      <header className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <div>
          <h1 className="text-3xl font-bold text-gray-900">Legal Ordinances Repository</h1>
          <p className="mt-1 text-gray-600">Authenticated ordinance and legal data from the management service.</p>
        </div>
        {isAdmin ? (
          <Button type="button" onClick={() => {
            setMetadataTarget(null);
            setMetadataError(null);
            setMetadataOpen(true);
          }}>Create ordinance</Button>
        ) : (
          <Badge variant="outline" className="w-fit">Read-only · ordinance changes require Admin access</Badge>
        )}
      </header>

      <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5" aria-label="Ordinance totals">
        <Card className="border-l-4 border-l-blue-600">
          <CardHeader className="pb-3">          <CardDescription>Matching ordinances</CardDescription><CardTitle className="text-3xl">{count}</CardTitle></CardHeader>
          <CardContent><p className="text-sm text-gray-600">Backend result count across all pages</p></CardContent>
        </Card>
        {(["active", "amended", "repealed", "replaced"] as const).map((status) => (
          <Card key={status} className="border-l-4 border-l-slate-500">
            <CardHeader className="pb-3"><CardDescription>{statusLabels[status]}</CardDescription><CardTitle className="text-3xl">{legalCounts[status]}</CardTitle></CardHeader>
            <CardContent><p className="text-sm text-gray-600">Current result set</p></CardContent>
          </Card>
        ))}
      </section>

      <Card>
        <CardContent className="space-y-4 pt-6">
          <div className="flex flex-col gap-3 lg:flex-row">
            <div className="relative min-w-0 flex-1">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" aria-hidden="true" />
              <Input
                placeholder="Search ordinance number, title, or issuing body"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                className="pl-10"
                aria-label="Search ordinances"
              />
            </div>
            <div className="flex flex-wrap gap-2" role="group" aria-label="Filter by legal status">
              {(["all", "active", "amended", "repealed", "replaced"] as const).map((status) => (
                <Button
                  key={status}
                  type="button"
                  size="sm"
                  variant={statusFilter === status ? "default" : "outline"}
                  aria-pressed={statusFilter === status}
                  onClick={() => setStatusFilter(status)}
                >
                  {status === "all" ? "All" : statusLabels[status]}
                </Button>
              ))}
            </div>
            <Button type="button" variant="outline" onClick={() => void refreshOrdinances(filters)} disabled={listLoading}>
              <RefreshCw className={`mr-2 h-4 w-4 ${listLoading ? "animate-spin" : ""}`} />
              Refresh
            </Button>
          </div>
          {listLoading && <p className="text-sm text-slate-600" role="status">Loading ordinances from the backend…</p>}
          {listError && (
            <div className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800" role="alert">
              Ordinances could not be loaded: {listError}
            </div>
          )}
          {metadataError && !metadataOpen && (
            <div className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800" role="alert">
              Ordinance metadata could not be loaded: {metadataError}
            </div>
          )}
        </CardContent>
      </Card>

      <div className="space-y-4" aria-live="polite">
        {!listLoading && !listError && ordinances.length === 0 && (
          <Card><CardContent className="py-12 text-center">
            <FileText className="mx-auto mb-4 h-12 w-12 text-gray-400" aria-hidden="true" />
            <p className="text-gray-700">{search.trim() || statusFilter !== "all" ? "No backend ordinances match these filters." : "No ordinances are recorded in the backend."}</p>
          </CardContent></Card>
        )}
        {ordinances.map((ordinance) => (
          <Card key={ordinance.id} className="transition-shadow hover:shadow-md">
            <CardContent className="pt-6">
              <div className="flex items-start gap-4">
                <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-blue-100">
                  <ScrollText className="h-6 w-6 text-blue-700" aria-hidden="true" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-xl font-bold text-gray-900">Ordinance No. {ordinance.number}</h2>
                    <Badge className="capitalize">{statusLabels[ordinance.legalStatus]}</Badge>
                    {ordinance.lifecycleStatus === "retired" && <Badge variant="outline">Retired · administrative</Badge>}
                  </div>
                  <h3 className="mt-1 text-lg text-gray-800">{ordinance.title}</h3>
                  <div className="mt-3 grid gap-2 text-sm text-gray-600 sm:grid-cols-2">
                    <p>Issuing body: {ordinance.issuingBody}</p>
                    <p>Date enacted: {ordinance.dateEnacted || "Not recorded"}</p>
                    <p>Effectivity date: {ordinance.effectivityDate || "Not recorded"}</p>
                    <p>Record ID: <span className="font-mono text-xs">{ordinance.id}</span></p>
                  </div>
                  <div className="mt-4 flex flex-wrap gap-2">
                    <Button type="button" size="sm" variant="outline" onClick={() => openDetails(ordinance.id)}>
                      View backend details
                    </Button>
                    {isAdmin && ordinance.lifecycleStatus === "active" && (
                      <Button type="button" size="sm" variant="outline" onClick={() => {
                        setMetadataError(null);
                        void refreshOrdinance(ordinance.id).then((detail) => {
                          setMetadataTarget(detail);
                          setMetadataOpen(true);
                        }).catch((error: unknown) => setMetadataError(getApiErrorMessage(error)));
                      }}>
                        Edit metadata
                      </Button>
                    )}
                  </div>
                </div>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      <Dialog open={detailOpen} onOpenChange={setDetailOpen}>
        <DialogContent className="flex max-h-[90vh] w-[96vw] max-w-4xl flex-col overflow-hidden">
          <DialogHeader>
            <DialogTitle>Ordinance details</DialogTitle>
            <DialogDescription>Ordinance data and legal interpretation are backend-authoritative; legal changes are explicit backend commands.</DialogDescription>
          </DialogHeader>
          <div className="min-h-0 overflow-y-auto">
            {selectedId && detailNotFound[selectedId]
              ? <p className="rounded border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900" role="status">This ordinance was not found in the backend.</p>
              : selectedId && (
                <div className="space-y-4 p-1">
                  <BackendOrdinanceReadDetails ordinanceId={selectedId} />
                  {isAdmin && <BackendOrdinanceAdminTools ordinanceId={selectedId} filters={filters} />}
                </div>
              )}
          </div>
        </DialogContent>
      </Dialog>
      <BackendOrdinanceMetadataDialog
        open={metadataOpen}
        ordinance={metadataTarget}
        saving={metadataSaving}
        error={metadataError}
        onClose={() => {
          if (!metadataSaving) {
            setMetadataOpen(false);
            setMetadataTarget(null);
            setMetadataError(null);
          }
        }}
        onSave={async (input: OrdinanceWriteInput) => {
          if (metadataSaving) return;
          setMetadataSaving(true);
          setMetadataError(null);
          try {
            const saved = metadataTarget
              ? await updateOrdinance(metadataTarget.id, input)
              : await createOrdinance(input);
            await Promise.all([
              refreshOrdinances(filters),
              refreshOrdinance(saved.id),
              refreshRelationships(saved.id),
              ...saved.linkedMpas.map((link) => refreshMpaLegalData(link.mpa.id)),
            ]);
            setMetadataOpen(false);
            setMetadataTarget(null);
            if (!metadataTarget) openDetails(saved.id);
          } catch (error) {
            setMetadataError(getApiErrorMessage(error));
          } finally {
            setMetadataSaving(false);
          }
        }}
      />
    </div>
  );
}

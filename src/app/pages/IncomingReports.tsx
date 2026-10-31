import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card';
import { useAuth } from '../contexts/AuthContext';
import { logAuditEvent } from '../services/auditLogger';
import { Button } from '../components/ui/button';
import { Badge } from '../components/ui/badge';
import { Input } from '../components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../components/ui/tabs';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../components/ui/dialog';
import { Textarea } from '../components/ui/textarea';
import { Label } from '../components/ui/label';
import { Search, Eye, CheckCircle, XCircle, AlertTriangle, Calendar, MapPin, User, Zap, AlertCircle } from 'lucide-react';
import { toast } from 'sonner';
import {
  analyzeAllReports,
  ReportAnalysis,
} from '../lib/staffReportAnalyzer';
import { loadCitizenReports, saveCitizenReports } from '../lib/citizenReportStorage';

interface ReportImage {
  name: string;
  preview: string;
  type: string;
}

interface Report {
  id: string;
  category: string;
  title: string;
  description: string;
  location: string;
  status: string;
  severity?: string;
  incidentDate?: string;
  incidentTime?: string;
  latitude?: number;
  longitude?: number;
  images?: ReportImage[];
  imageCount?: number;
  submittedBy: string;
  submittedAt: string;
  staffNotes?: string;
  verificationStatus?: 'new' | 'under_review' | 'verified' | 'flagged';
}

export default function IncomingReports() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const [reports, setReports] = useState<Report[]>([]);
  const [filteredReports, setFilteredReports] = useState<Report[]>([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedReport, setSelectedReport] = useState<Report | null>(null);
  const [selectedAnalysis, setSelectedAnalysis] = useState<ReportAnalysis | null>(null);
  const [analysisPanelOpen, setAnalysisPanelOpen] = useState(false);
  const [showVerificationDialog, setShowVerificationDialog] = useState(false);
  const [verificationAction, setVerificationAction] = useState<'valid' | 'invalid' | 'review' | null>(null);
  const [staffNotes, setStaffNotes] = useState('');
  const [previewImage, setPreviewImage] = useState<ReportImage | null>(null);
  const [sortBy, setSortBy] = useState<'recent' | 'priority'>('recent');
  const [analyses, setAnalyses] = useState<ReportAnalysis[]>([]);

  // Load reports from storage helper and analyze
  useEffect(() => {
    const reload = () => {
      const stored = loadCitizenReports();

      // Coerce storage items into the `Report` shape expected by this component
      const coerced = stored.map((s) => ({
        id: s.id,
        category: s.category,
        title: s.title,
        description: s.description,
        location: s.location || '',
        status: s.status || 'Submitted',
        severity: s.severity || undefined,
        incidentDate: s.incidentDate || undefined,
        incidentTime: s.incidentTime || undefined,
        latitude: typeof s.latitude === 'number' ? s.latitude : undefined,
        longitude: typeof s.longitude === 'number' ? s.longitude : undefined,
        images: s.images || [],
        imageCount: s.imageCount || 0,
        submittedBy: s.submittedBy || 'Anonymous',
        submittedAt: s.submittedAt || new Date().toISOString(),
        staffNotes: s.staffNotes || undefined,
        verificationStatus: s.verificationStatus || 'new',
      })) as Report[];

      setReports(coerced);
      setFilteredReports(coerced);
      const analyzed = analyzeAllReports(coerced as any);
      setAnalyses(analyzed);
    };

    reload();

    // Refresh when other tabs or parts of app update reports
    const onStorage = (e: StorageEvent) => {
      if (e.key === null || e.key === 'citizen_reports') reload();
    };
    const onCustom = () => reload();

    window.addEventListener('storage', onStorage);
    window.addEventListener('citizen_reports_updated', onCustom as EventListener);

    return () => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('citizen_reports_updated', onCustom as EventListener);
    };
  }, []);

  // Filter and sort reports
  useEffect(() => {
    let filtered = reports.filter(
      (r) =>
        r.title.toLowerCase().includes(searchTerm.toLowerCase()) ||
        r.category.toLowerCase().includes(searchTerm.toLowerCase()) ||
        r.submittedBy.toLowerCase().includes(searchTerm.toLowerCase())
    );

    // Sort by priority or recency
    if (sortBy === 'priority') {
      filtered = filtered.sort((a, b) => {
        const analysisA = analyses.find((an) => an.report.id === a.id);
        const analysisB = analyses.find((an) => an.report.id === b.id);
        return (analysisB?.priority.priorityScore || 0) - (analysisA?.priority.priorityScore || 0);
      });
    } else {
      filtered = filtered.sort(
        (a, b) => new Date(b.submittedAt).getTime() - new Date(a.submittedAt).getTime()
      );
    }

    setFilteredReports(filtered);
  }, [searchTerm, reports, sortBy, analyses]);

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'new':
        return 'bg-blue-100 text-blue-800';
      case 'under_review':
        return 'bg-yellow-100 text-yellow-800';
      case 'verified':
        return 'bg-green-100 text-green-800';
      case 'flagged':
        return 'bg-red-100 text-red-800';
      default:
        return 'bg-gray-100 text-gray-800';
    }
  };

  const getStatusLabel = (status: string) => {
    switch (status) {
      case 'new':
        return 'New';
      case 'under_review':
        return 'Under Review';
      case 'verified':
        return 'Verified';
      case 'flagged':
        return 'Flagged';
      default:
        return status;
    }
  };

  const getReportsByStatus = (status: 'new' | 'under_review' | 'verified' | 'flagged') => {
    return filteredReports.filter((r) => r.verificationStatus === status);
  };

  const getPriorityColor = (level: string) => {
    switch (level) {
      case 'CRITICAL':
        return 'bg-red-100 text-red-800';
      case 'HIGH':
        return 'bg-orange-100 text-orange-800';
      case 'MEDIUM':
        return 'bg-yellow-100 text-yellow-800';
      case 'LOW':
        return 'bg-green-100 text-green-800';
      default:
        return 'bg-gray-100 text-gray-800';
    }
  };

  const confirmVerification = () => {
    if (!selectedReport || !verificationAction) return;

    const updatedReports = reports.map((r) => {
      if (r.id === selectedReport.id) {
        let newStatus: string;
        let newVerificationStatus: 'new' | 'under_review' | 'verified' | 'flagged';

        switch (verificationAction) {
          case 'valid':
            newStatus = 'Verified';
            newVerificationStatus = 'verified';
            break;
          case 'invalid':
            newStatus = 'Flagged';
            newVerificationStatus = 'flagged';
            break;
          case 'review':
            newStatus = 'Under Review';
            newVerificationStatus = 'under_review';
            break;
          default:
            newStatus = r.status;
            newVerificationStatus = r.verificationStatus || 'new';
        }

        return {
          ...r,
          status: newStatus,
          verificationStatus: newVerificationStatus,
          staffNotes,
        };
      }
      return r;
    });

    setReports(updatedReports);
    setFilteredReports(
      updatedReports.filter(
        (r) =>
          r.title.toLowerCase().includes(searchTerm.toLowerCase()) ||
          r.category.toLowerCase().includes(searchTerm.toLowerCase()) ||
          r.submittedBy.toLowerCase().includes(searchTerm.toLowerCase())
      )
    );
    // Persist via centralized storage helper
    saveCitizenReports(updatedReports as any);

    const actionLabels: Record<'valid' | 'invalid' | 'review', string> = {
      valid: 'marked as Valid',
      invalid: 'marked as Invalid',
      review: 'sent to Admin Review',
    };

    logAuditEvent({
      user: user?.email ?? 'unknown',
      role: user?.role,
      action:
        verificationAction === 'valid'
          ? 'Incident Report Verified'
          : verificationAction === 'invalid'
          ? 'Incident Report Flagged'
          : 'Incident Report Sent for Review',
      target: selectedReport?.title || selectedReport?.id || 'Unknown',
      details: `Report ${selectedReport?.id} ${actionLabels[verificationAction]}`,
      status: 'Success',
      module: 'Reporting System',
    });

    toast.success(`Report ${actionLabels[verificationAction]}`, {
      description: `Tracking ID: ${selectedReport.id}`,
    });

    setShowVerificationDialog(false);
    setSelectedReport(null);
    setSelectedAnalysis(null);
    setStaffNotes('');
    setVerificationAction(null);
  };

  const ReportCard = ({ report }: { report: Report }) => {
    const analysis = analyses.find((a) => a.report.id === report.id);
    const [summaryExpanded, setSummaryExpanded] = useState(false);
    if (!analysis) return null;

    const summaryText = analysis.summary.summaryText || '';
    const showToggle = summaryText.length > 180;

    const handleViewReport = (r: Report) => {
      setSelectedReport(r);
      setSelectedAnalysis(analysis);
      setStaffNotes(r.staffNotes || '');
      setAnalysisPanelOpen(true);
    };

    return (
      <Card
        className="min-h-[24rem] cursor-pointer transition-all hover:shadow-md hover:border-blue-300"
        onClick={() => handleViewReport(report)}
      >
        <CardHeader className="pb-2">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="mb-2 flex flex-wrap gap-2">
                <Badge className="bg-blue-100 text-blue-800">{report.category}</Badge>
                <Badge className={getStatusColor(report.verificationStatus || 'new')}>
                  {getStatusLabel(report.verificationStatus || 'new')}
                </Badge>
                <Badge className={getPriorityColor(analysis.priority.priorityLevel)}>
                  {analysis.priority.priorityScore}/100
                </Badge>

                {analysis.duplicate.isDuplicate && (
                  <Badge variant="outline" className="border-orange-200 bg-orange-50 text-orange-700">
                    <AlertCircle className="h-3 w-3 mr-1" />
                    {analysis.duplicate.similarReportIds.length} duplicates
                  </Badge>
                )}

                {analysis.cluster && analysis.cluster.clusterSize > 1 && (
                  <Badge variant="outline" className="border-purple-200 bg-purple-50 text-purple-700">
                    <Zap className="h-3 w-3 mr-1" />
                    Cluster ({analysis.cluster.clusterSize})
                  </Badge>
                )}
              </div>
              <CardTitle className="text-lg line-clamp-2 break-words whitespace-normal leading-relaxed">{report.title}</CardTitle>
            </div>
            <span className="text-xs font-mono text-gray-500 shrink-0">{report.id}</span>
          </div>
        </CardHeader>
        <CardContent className="grid gap-3 overflow-x-hidden">
          {summaryText && (
            <div className="rounded-lg border border-blue-100 bg-blue-50 p-3 text-sm text-blue-900">
              <div className={summaryExpanded ? 'break-words whitespace-normal leading-relaxed' : 'line-clamp-3 break-words whitespace-normal leading-relaxed'}>{summaryText}</div>
              {showToggle && (
                <button
                  type="button"
                  className="mt-2 text-blue-700 underline decoration-dotted"
                  onClick={(e) => {
                    e.stopPropagation();
                    setSummaryExpanded(!summaryExpanded);
                  }}
                >
                  {summaryExpanded ? 'View less' : 'View more'}
                </button>
              )}
            </div>
          )}

          <div className="grid gap-3 items-start sm:grid-cols-2">
            <div className="space-y-2 min-w-0">
              <p className="line-clamp-2 text-sm text-gray-700 break-words whitespace-normal leading-relaxed">{report.description}</p>
              {analysis.priority.riskFactors.length > 0 && (
                <div className="flex w-full flex-wrap gap-1 overflow-hidden max-w-full">
                  {analysis.priority.riskFactors.map((factor, idx) => (
                    <Badge
                      key={idx}
                      variant="outline"
                      className="max-w-full break-words whitespace-normal text-[11px] bg-amber-50 border-amber-200 text-amber-800"
                    >
                      {factor}
                    </Badge>
                  ))}
                </div>
              )}
            </div>

            <div className="flex flex-col gap-2 text-xs text-gray-600 min-w-0">
              <div className="flex flex-wrap items-center gap-3">
                <div className="inline-flex min-w-0 items-center gap-1">
                  <User className="h-3 w-3" />
                  <span className="break-words whitespace-normal">{report.submittedBy}</span>
                </div>
                {report.location && (
                  <div className="inline-flex min-w-0 items-center gap-1">
                    <MapPin className="h-3 w-3" />
                    <span className="break-words whitespace-normal">{report.location}</span>
                  </div>
                )}
              </div>
              <div className="inline-flex items-center gap-1">
                <Calendar className="h-3 w-3" />
                <span>{new Date(report.submittedAt).toLocaleDateString()}</span>
              </div>
              {report.severity && (
                <div className="inline-flex items-center gap-1">
                  <span className="font-medium text-gray-900">Severity:</span>
                  <span>{report.severity}</span>
                </div>
              )}
            </div>
          </div>
        </CardContent>
      </Card>
    );
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div>
        <h2 className="text-2xl md:text-3xl font-bold text-gray-900">Incoming Reports</h2>
        <p className="mt-1 text-sm md:text-base text-gray-600">
          AI-powered triage system with intelligent clustering and duplicate detection
        </p>
      </div>

      {/* Stats Summary */}
      <div className="grid gap-4 grid-cols-2 md:grid-cols-4">
        <Card>
          <CardHeader className="pb-3">
            <CardDescription>New Reports</CardDescription>
            <CardTitle className="text-3xl text-blue-600">
              {getReportsByStatus('new').length}
            </CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader className="pb-3">
            <CardDescription>Under Review</CardDescription>
            <CardTitle className="text-3xl text-yellow-600">
              {getReportsByStatus('under_review').length}
            </CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader className="pb-3">
            <CardDescription>Verified</CardDescription>
            <CardTitle className="text-3xl text-green-600">
              {getReportsByStatus('verified').length}
            </CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader className="pb-3">
            <CardDescription>Flagged</CardDescription>
            <CardTitle className="text-3xl text-red-600">
              {getReportsByStatus('flagged').length}
            </CardTitle>
          </CardHeader>
        </Card>
      </div>

      {/* Search and Sort Controls */}
      <div className="flex gap-2 flex-col md:flex-row items-start md:items-center">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
          <Input
            placeholder="Search reports by title, category, or submitter..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="pl-9"
          />
        </div>
        <div className="flex gap-2">
          <Button
            variant={sortBy === 'recent' ? 'default' : 'outline'}
            onClick={() => setSortBy('recent')}
            size="sm"
          >
            Recent
          </Button>
          <Button
            variant={sortBy === 'priority' ? 'default' : 'outline'}
            onClick={() => setSortBy('priority')}
            size="sm"
            className="gap-1"
          >
            <Zap className="h-4 w-4" />
            Priority
          </Button>
        </div>
      </div>

      {/* Tabs for filtering */}
      <Tabs defaultValue="all" className="w-full">
        <TabsList>
          <TabsTrigger value="all">All Reports ({filteredReports.length})</TabsTrigger>
          <TabsTrigger value="new">New ({getReportsByStatus('new').length})</TabsTrigger>
          <TabsTrigger value="under_review">
            Under Review ({getReportsByStatus('under_review').length})
          </TabsTrigger>
          <TabsTrigger value="verified">
            Verified ({getReportsByStatus('verified').length})
          </TabsTrigger>
          <TabsTrigger value="flagged">
            Flagged ({getReportsByStatus('flagged').length})
          </TabsTrigger>
        </TabsList>

        <TabsContent value="all" className="grid gap-4 md:grid-cols-2 lg:grid-cols-3 mt-4">
          {filteredReports.length === 0 ? (
            <Card className="p-12 text-center">
              <p className="text-gray-500">No reports found</p>
            </Card>
          ) : (
            filteredReports.map((report) => <ReportCard key={report.id} report={report} />)
          )}
        </TabsContent>

        <TabsContent value="new" className="grid gap-4 md:grid-cols-2 lg:grid-cols-3 mt-4">
          {getReportsByStatus('new').map((report) => (
            <ReportCard key={report.id} report={report} />
          ))}
        </TabsContent>

        <TabsContent value="under_review" className="grid gap-4 md:grid-cols-2 lg:grid-cols-3 mt-4">
          {getReportsByStatus('under_review').map((report) => (
            <ReportCard key={report.id} report={report} />
          ))}
        </TabsContent>

        <TabsContent value="verified" className="grid gap-4 md:grid-cols-2 lg:grid-cols-3 mt-4">
          {getReportsByStatus('verified').map((report) => (
            <ReportCard key={report.id} report={report} />
          ))}
        </TabsContent>

        <TabsContent value="flagged" className="grid gap-4 md:grid-cols-2 lg:grid-cols-3 mt-4">
          {getReportsByStatus('flagged').map((report) => (
            <ReportCard key={report.id} report={report} />
          ))}
        </TabsContent>
      </Tabs>

      {/* Report Details Dialog with Analysis */}
      {selectedReport && selectedAnalysis && !showVerificationDialog && (
        <Dialog open={!!selectedReport} onOpenChange={() => setSelectedReport(null)}>
          <DialogContent className="max-w-5xl w-full h-[90vh] flex flex-col overflow-hidden overflow-x-hidden">
            <DialogHeader>
              <DialogTitle>Incident Inspector</DialogTitle>
              <DialogDescription>Quickly review the report and verification actions.</DialogDescription>
            </DialogHeader>

            <div className="flex-1 overflow-y-auto overflow-x-hidden pr-2 space-y-6">
              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
                <div className="flex flex-wrap items-start gap-3">
                  <div className="flex-1 min-w-0">
                    <h3 className="text-xl font-semibold text-slate-900">
                      {selectedReport.title}
                    </h3>
                    <div className="mt-2 flex flex-wrap gap-2 text-sm">
                      <Badge className="bg-blue-100 text-blue-800">{selectedReport.category}</Badge>
                      <Badge className={getStatusColor(selectedReport.verificationStatus || 'new')}>
                        {getStatusLabel(selectedReport.verificationStatus || 'new')}
                      </Badge>
                      <Badge className={getPriorityColor(selectedAnalysis.priority.priorityLevel)}>
                        {selectedAnalysis.priority.priorityScore}/100
                      </Badge>
                    </div>
                  </div>
                  <div className="text-right text-xs font-mono text-slate-500">
                    {selectedReport.id}
                  </div>
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2 overflow-x-hidden">
                <div className="rounded-2xl border border-slate-200 bg-white p-4">
                  <p className="text-xs text-slate-500 uppercase tracking-[0.2em]">Submitted By</p>
                  <p className="mt-2 text-sm font-medium text-slate-900 break-words leading-relaxed whitespace-pre-wrap">{selectedReport.submittedBy}</p>
                </div>
                <div className="rounded-2xl border border-slate-200 bg-white p-4">
                  <p className="text-xs text-slate-500 uppercase tracking-[0.2em]">Date</p>
                  <p className="mt-2 text-sm font-medium text-slate-900 leading-relaxed whitespace-pre-wrap">{new Date(selectedReport.submittedAt).toLocaleString()}</p>
                </div>
                <div className="rounded-2xl border border-slate-200 bg-white p-4">
                  <p className="text-xs text-slate-500 uppercase tracking-[0.2em]">Location</p>
                  <p className="mt-2 text-sm font-medium text-slate-900 break-words leading-relaxed whitespace-pre-wrap">{selectedReport.location || 'Unknown'}</p>
                </div>
                <div className="rounded-2xl border border-slate-200 bg-white p-4">
                  <p className="text-xs text-slate-500 uppercase tracking-[0.2em]">Severity</p>
                  <p className="mt-2 text-sm font-medium text-slate-900 leading-relaxed whitespace-pre-wrap">{selectedReport.severity || 'Not specified'}</p>
                </div>
              </div>

              <div className="rounded-2xl border border-slate-200 bg-white p-4 overflow-x-hidden">
                <button
                  type="button"
                  className="flex w-full items-center justify-between gap-3 text-left text-sm font-semibold text-slate-900"
                  onClick={() => setAnalysisPanelOpen(!analysisPanelOpen)}
                >
                  <span>AI Analysis</span>
                  <span className="text-slate-500">{analysisPanelOpen ? 'Hide details' : 'Show details'}</span>
                </button>

                {analysisPanelOpen ? (
                  <div className="mt-4 space-y-4">
                    <div className="rounded-xl bg-slate-50 p-3 text-sm text-slate-900 overflow-x-hidden">
                      <p className="font-medium text-slate-900 mb-2">Summary</p>
                      <p className="whitespace-pre-wrap break-words leading-relaxed">{selectedAnalysis.summary.summaryText}</p>
                    </div>

                    {selectedAnalysis.summary.keySignals.length > 0 && (
                      <div className="grid gap-2 sm:grid-cols-2 overflow-x-hidden">
                        {selectedAnalysis.summary.keySignals.map((signal, idx) => (
                          <Badge key={idx} variant="secondary" className="break-words">
                            {signal}
                          </Badge>
                        ))}
                      </div>
                    )}

                    <div className="grid gap-3 md:grid-cols-2 overflow-x-hidden">
                      {selectedAnalysis.duplicate.isDuplicate && (
                        <div className="rounded-xl border border-orange-200 bg-orange-50 p-3 text-sm text-orange-900">
                          <p className="font-semibold">Duplicate Detection</p>
                          <p className="mt-2 leading-relaxed whitespace-pre-wrap">{selectedAnalysis.duplicate.similarReportIds.length} similar report(s)</p>
                          <p className="mt-1 text-xs text-orange-700 leading-relaxed whitespace-pre-wrap">Similarity: {(selectedAnalysis.duplicate.similarityScore * 100).toFixed(0)}%</p>
                        </div>
                      )}
                      {selectedAnalysis.cluster && selectedAnalysis.cluster.clusterSize > 1 && (
                        <div className="rounded-xl border border-purple-200 bg-purple-50 p-3 text-sm text-purple-900">
                          <p className="font-semibold">Cluster Info</p>
                          <p className="mt-2 leading-relaxed whitespace-pre-wrap">{selectedAnalysis.cluster.clusterSize} reports</p>
                          <p className="mt-1 text-xs text-purple-700 leading-relaxed whitespace-pre-wrap">Risk: {selectedAnalysis.cluster.clusterRiskLevel}</p>
                        </div>
                      )}
                      {selectedAnalysis.priority.riskFactors.length > 0 && (
                        <div className="rounded-xl border border-yellow-200 bg-yellow-50 p-3 text-sm text-yellow-900">
                          <p className="font-semibold">Risk Factors</p>
                          <div className="mt-2 flex flex-wrap gap-2 break-words">
                            {selectedAnalysis.priority.riskFactors.map((factor, idx) => (
                              <Badge key={idx} variant="outline" className="text-[11px] bg-yellow-50 border-yellow-200 text-yellow-900 break-words">
                                {factor}
                              </Badge>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700 overflow-x-hidden">
                    <p className="whitespace-pre-wrap break-words leading-relaxed">{selectedAnalysis.summary.summaryText}</p>
                  </div>
                )}
              </div>

              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4 overflow-x-hidden">
                <p className="text-xs uppercase tracking-[0.2em] text-slate-500">Description</p>
                <p className="mt-2 text-sm text-slate-900 whitespace-pre-wrap leading-relaxed">{selectedReport.description}</p>
              </div>

              {selectedReport.images && selectedReport.images.length > 0 && (
                <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4 overflow-x-hidden">
                  <p className="text-xs uppercase tracking-[0.2em] text-slate-500 mb-3">
                    Uploaded Evidence
                  </p>

                  <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
                    {selectedReport.images.map((image, index) => (
                      <button
                        key={index}
                        type="button"
                        onClick={() => setPreviewImage(image)}
                        className="group overflow-hidden rounded-xl border border-slate-200 bg-white hover:shadow-xl hover:scale-[1.02] transition-all duration-200"
                      >
                        <div className="relative">
                          <img
                            src={image.preview}
                            alt={image.name}
                            className="w-full h-40 object-cover"
                          />

                          <div className="absolute inset-0 bg-black/0 group-hover:bg-black/30 transition flex items-center justify-center">
                            <span className="opacity-0 group-hover:opacity-100 text-white text-sm font-medium transition">
                              Click to Inspect
                            </span>
                          </div>
                        </div>

                        <div className="p-2 text-left">
                          <p className="text-xs text-slate-600 truncate">
                            {image.name}
                          </p>
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4 overflow-x-hidden">
                <Label htmlFor="staffNotes" className="text-xs uppercase tracking-[0.2em] text-slate-500">
                  Staff Notes
                </Label>
                <Textarea
                  id="staffNotes"
                  value={staffNotes}
                  onChange={(e) => setStaffNotes(e.target.value)}
                  placeholder="Add verification notes, observations, or recommendations..."
                  rows={6}
                  className="mt-2"
                />
              </div>
            </div>

            <DialogFooter className="sticky bottom-0 z-10 flex flex-wrap items-center gap-2 border-t border-slate-200 bg-white/95 px-4 py-3 backdrop-blur">
              <Button
                variant="outline"
                onClick={() => setSelectedReport(null)}
              >
                Close
              </Button>
              <Button
                variant="outline"
                className="gap-2"
                onClick={() => {
                  setVerificationAction('review');
                  setShowVerificationDialog(true);
                }}
              >
                <Eye className="h-4 w-4" />
                Send to Admin Review
              </Button>
              <Button
                variant="outline"
                className="gap-2 text-red-600 hover:bg-red-50"
                onClick={() => {
                  setVerificationAction('invalid');
                  setShowVerificationDialog(true);
                }}
              >
                <XCircle className="h-4 w-4" />
                Mark Invalid
              </Button>
              <Button
                className="gap-2 bg-green-600 hover:bg-green-700"
                onClick={() => {
                  setVerificationAction('valid');
                  setShowVerificationDialog(true);
                }}
              >
                <CheckCircle className="h-4 w-4" />
                Mark Valid
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      {/* Verification Confirmation Dialog */}
      <Dialog open={showVerificationDialog} onOpenChange={setShowVerificationDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {verificationAction === 'valid' && 'Confirm Verification'}
              {verificationAction === 'invalid' && 'Flag as Invalid'}
              {verificationAction === 'review' && 'Send to Admin Review'}
            </DialogTitle>
            <DialogDescription>
              {verificationAction === 'valid' &&
                'This report will be marked as verified and may be forwarded to admin for final approval.'}
              {verificationAction === 'invalid' &&
                'This report will be flagged as invalid and will not proceed further.'}
              {verificationAction === 'review' &&
                'This report will be sent to admin for detailed review and decision.'}
            </DialogDescription>
          </DialogHeader>

          <div className="py-4">
            <p className="text-sm text-gray-700">
              <strong>Report:</strong> {selectedReport?.title}
            </p>
            {staffNotes && (
              <div className="mt-3">
                <p className="text-sm text-gray-700 font-medium">Your Notes:</p>
                <p className="text-sm text-gray-600 mt-1">{staffNotes}</p>
              </div>
            )}
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setShowVerificationDialog(false)}>
              Cancel
            </Button>
            <Button onClick={confirmVerification}>Confirm</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!previewImage} onOpenChange={() => setPreviewImage(null)}>
        <DialogContent className="max-w-6xl w-full bg-black border-none p-2 overflow-hidden">
          {previewImage && (
            <div className="relative flex flex-col items-center">
              <img
                src={previewImage.preview}
                alt={previewImage.name}
                className="max-h-[85vh] w-auto object-contain rounded-lg"
              />

              <div className="mt-3 text-center">
                <p className="text-sm text-white break-all">
                  {previewImage.name}
                </p>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

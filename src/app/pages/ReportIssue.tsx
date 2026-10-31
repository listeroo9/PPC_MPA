import { useCallback, useState } from 'react';
import { useNavigate } from 'react-router';
import { useAuth } from '../contexts/AuthContext';
import { logAuditEvent } from '../services/auditLogger';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Textarea } from '../components/ui/textarea';
import { getMpaCompatiblePolygonArrays } from '../lib/mpaSpatialComponents';
import { Label } from '../components/ui/label';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../components/ui/select';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../components/ui/dialog';
import { Alert, AlertDescription, AlertTitle } from '../components/ui/alert';
import { SimpleMapView } from '../components/SimpleMapView';
import { AlertCircle, Camera, MapPin, Send, ArrowLeft, Info, Lightbulb, X, AlertTriangle, Zap } from 'lucide-react';
import { toast } from 'sonner';
import { mockMPAs, MPA } from '../data/mockData';
import { addCitizenReport } from '../lib/citizenReportStorage';

type ReportImage = {
  name: string;
  preview: string;
  type: string;
};

export default function ReportIssue() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [formData, setFormData] = useState({
    category: undefined as string | undefined,
    title: '',
    description: '',
    location: '',
    severity: undefined as string | undefined,
    incidentDate: '',
    incidentTime: '',
    latitude: 0,
    longitude: 0,
  });

  const [uploadedFiles, setUploadedFiles] = useState<ReportImage[]>([]);
  const [showConfirmation, setShowConfirmation] = useState(false);
  const [duplicateWarning, setDuplicateWarning] = useState<{ exists: boolean; message: string }>({
    exists: false,
    message: '',
  });
  const [aiSuggestions, setAiSuggestions] = useState<{
    category?: string;
    severity?: string;
    title?: string;
  }>({});
  const [nearestMpa, setNearestMpa] = useState<{
    name: string;
    type: string;
    barangay: string;
  } | null>(null);

  const categories = [
    'Illegal Fishing',
    'Coral Damage',
    'Marine Pollution',
    'Wildlife Disturbance',
    'Other Environmental Issue',
  ];

  const severityOptions = ['Low', 'Medium', 'High', 'Critical'];

  // AI keyword-based suggestions (multilingual, scoring-based)
  const getAiSuggestions = (description: string) => {
    // Normalize input: lowercase, strip punctuation, collapse whitespace
    const normalize = (s: string) =>
      s
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/[^\p{L}\p{N}\s]+/gu, " ")
        .replace(/\s+/g, " ")
        .trim();

    const text = normalize(description || "");
    const suggestions: typeof aiSuggestions = {};

    // Input gating: require meaningful input before any suggestion
    const MIN_CHARS = 15;
    const MIN_MEANINGFUL_WORDS = 1;
    const words = text.split(" ").filter(Boolean);
    const isMeaningfulWord = (w: string) => w.length >= 3 && /[aeiou]/i.test(w);
    const meaningfulCount = words.filter(isMeaningfulWord).length;

    // If user hasn't typed enough meaningful content, clear suggestions and return
    if (text.length < MIN_CHARS && meaningfulCount < MIN_MEANINGFUL_WORDS) {
      setAiSuggestions({});
      return;
    }

    // Basic gibberish check: require at least 50% of words to be 'meaningful' OR meet minimum meaningful words
    if (words.length > 0) {
      const meaningfulRatio = meaningfulCount / words.length;
      if (meaningfulRatio < 0.5 && meaningfulCount < MIN_MEANINGFUL_WORDS) {
        setAiSuggestions({});
        return;
      }
    }

    // Helper to escape regex
    const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

    // ------------------
    // Category keywords (multilingual: English / Tagalog / Taglish)
    // ------------------
    const categoryKeywords: Record<string, Array<[string, number]>> = {
      "Marine Pollution": [
        ["oil spill", 5],
        ["chemical spill", 4],
        ["dead fish", 3],
        ["pollution", 2],
        ["contaminated water", 3],
        ["sewage", 3],
        ["trash", 1],
        ["garbage", 1],
        ["plastic", 1],
        ["basura", 2],
        ["kalat", 2],
        ["polusyon", 2],
        ["maruming tubig", 3],
        ["maruming dagat", 3],
        ["pagbuhos ng langis", 5],
      ],
      "Illegal Fishing": [
        ["dynamite", 5],
        ["dynamita", 5],
        ["cyanide", 5],
        ["blast fishing", 5],
        ["blast", 4],
        ["compressor", 4],
        ["kompresor", 5],
        ["kompresor na", 5],
        ["illegal fishing", 4],
        ["illegal na pangingisda", 4],
        ["lambat", 2],
        ["net", 1],
        ["fishing net", 1],
        ["trawling", 2],
        ["patay na isda", 3],
        ["nanghuhuli", 2],
        ["pangingisda gamit", 3],
      ],
      "Coral Damage": [
        ["coral", 2],
        ["coral damage", 4],
        ["bleaching", 4],
        ["broken coral", 3],
        ["bahura", 3],
        ["sirang coral", 4],
        ["reef damage", 3],
        ["anchor damage", 3],
        ["pagguho", 2],
        ["coral bleaching", 4],
      ],
      "Wildlife Disturbance": [
        ["turtle", 2],
        ["sea turtle", 3],
        ["pawikan", 5],
        ["dead turtle", 4],
        ["stranded", 2],
        ["injured", 2],
        ["wildlife", 1],
        ["disturbance", 1],
        ["pagkagambala", 2],
      ],
      "Other Environmental Issue": [
        ["erosion", 2],
        ["landslide", 3],
        ["flood", 2],
        ["illegal dumping", 2],
        ["mangrove", 2],
        ["seagrass", 2],
        ["habitat loss", 3],
        ["pagkalbo", 2],
      ],
    };

    // ------------------
    // Severity keywords (multilingual)
    // ------------------
    const severityKeywords: Array<[string, number]> = [
      ["dynamite", 5],
      ["dynamita", 5],
      ["cyanide", 5],
      ["oil spill", 5],
      ["emergency", 4],
      ["urgent", 4],
      ["malala", 4],
      ["delikado", 4],
      ["malubha", 4],
      ["severe", 3],
      ["massive", 3],
      ["major", 2],
      ["significant", 2],
      ["malaki", 2],
      ["madami", 2],
      ["minor", 0.5],
      ["small", 0.5],
      ["konti", 0.5],
      ["maliit", 0.5],
    ];

    // ------------------
    // Compute category scores
    // ------------------
    const catScores: Record<string, number> = {};
    const catMatches: Record<string, string[]> = {};
    for (const cat of Object.keys(categoryKeywords)) {
      catScores[cat] = 0;
      catMatches[cat] = [];
      for (const [kw, w] of categoryKeywords[cat]) {
        try {
          const re = new RegExp(`\\b${esc(kw)}\\b`, "iu");
          if (re.test(text)) {
            catScores[cat] += w;
            catMatches[cat].push(kw);
          }
        } catch (e) {
          // ignore malformed keyword regex
        }
      }
    }

    // pick best category (highest score)
    let bestCategory: string | null = null;
    let bestCatScore = 0;
    for (const [cat, score] of Object.entries(catScores)) {
      if (score > bestCatScore) {
        bestCatScore = score;
        bestCategory = cat;
      }
    }

    // ------------------
    // Compute severity score
    // ------------------
    let sevScore = 0;
    const sevMatches: string[] = [];
    for (const [kw, w] of severityKeywords) {
      try {
        const re = new RegExp(`\\b${esc(kw)}\\b`, "iu");
        if (re.test(text)) {
          sevScore += w;
          sevMatches.push(kw);
        }
      } catch (e) {
        // ignore
      }
    }

    // category-specific escalation: explosives/poison -> bump severity
    const highRisk = ["dynamite", "dynamita", "cyanide", "oil spill", "compressor", "kompresor"];
    if (bestCategory === "Illegal Fishing") {
      for (const hr of highRisk) {
        const re = new RegExp(`\\b${esc(hr)}\\b`, "iu");
        if (re.test(text)) {
          sevScore += 5; // large bump
        }
      }
    }

    // Count total keyword matches across categories + severity
    const totalKeywordMatches = Object.values(catMatches).reduce((s, arr) => s + arr.length, 0) + sevMatches.length;

    // If there are no actual keyword matches, do not produce suggestions
    if (totalKeywordMatches === 0) {
      setAiSuggestions({});
      return;
    }

    // Apply category suggestion only if we have a positive score
    if (bestCategory && bestCatScore > 0) suggestions.category = bestCategory;

    // Map numeric severity to label and only set if we found severity signals
    if (sevScore > 0) {
      let severityLabel = "Low";
      if (sevScore >= 6) severityLabel = "Critical";
      else if (sevScore >= 3) severityLabel = "High";
      else if (sevScore > 0) severityLabel = "Medium";
      suggestions.severity = severityLabel;
    }

    // Title generation: only when we have a detected category or actual matched keywords
    if (!formData.title) {
      let title: string | undefined;

      if (bestCategory && bestCatScore > 0) {
        const verbMap: Record<string, string> = {
          "Illegal Fishing": "Illegal fishing activity",
          "Coral Damage": "Coral damage observed",
          "Marine Pollution": "Marine pollution reported",
          "Wildlife Disturbance": "Wildlife disturbance observed",
          "Other Environmental Issue": "Environmental concern reported",
        };
        const verb = verbMap[bestCategory] || bestCategory;
        const repr = (catMatches[bestCategory] && catMatches[bestCategory][0]) || sevMatches[0];
        const locationPart = formData.location ? ` near ${formData.location}` : "";
        const extra = repr ? ` (${repr})` : "";
        title = `${verb}${locationPart}${extra}`.replace(/\s+/g, " ").trim();
      } else if (totalKeywordMatches > 0) {
        // Use first matched keyword as concise title base
        const firstKw = Object.values(catMatches).flat()[0] || sevMatches[0];
        if (firstKw) {
          const locationPart = formData.location ? ` near ${formData.location}` : "";
          title = `${firstKw}${locationPart}`.replace(/\s+/g, " ").trim();
        }
      }

      if (title) suggestions.title = title;
    }

    // Finalize
    setAiSuggestions(suggestions);
  };

  // Find nearest MPA based on coordinates
  const findNearestMpa = useCallback((lat: number, lng: number) => {
    let nearest: MPA | null = null;
    let minDistance = Infinity;

    for (let i = 0; i < mockMPAs.length; i++) {
      const mpa = mockMPAs[i] as MPA;
      const firstPoint = getMpaCompatiblePolygonArrays(mpa)[0]?.[0] || mpa.coordinates[0];
      const mpaCenterLat = firstPoint?.[0] || 0;
      const mpaCenterLng = firstPoint?.[1] || 0;
      const distance = Math.sqrt(Math.pow(lat - mpaCenterLat, 2) + Math.pow(lng - mpaCenterLng, 2));

      if (distance < minDistance) {
        minDistance = distance;
        nearest = mpa;
      }
    }

    if (nearest !== null) {
      setNearestMpa({
        name: nearest.name,
        type: nearest.type,
        barangay: nearest.barangay,
      });
    }
  }, []);

  // Handle map coordinate click
  const handleMapCoordinateClick = useCallback((lat: number, lng: number) => {
    const coordString = `${lat.toFixed(4)}, ${lng.toFixed(4)}`;
    setFormData((prev) => ({
      ...prev,
      latitude: lat,
      longitude: lng,
      location: coordString,
    }));
    findNearestMpa(lat, lng);
    toast.success('Coordinates captured', {
      description: `Location: ${coordString}`,
    });
  }, [findNearestMpa]);

  // Handle file upload with validation
  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.currentTarget.files;
    if (!files) return;

    if (uploadedFiles.length + files.length > 3) {
      toast.error('Maximum 3 files allowed');
      return;
    }

    Array.from(files).forEach((file) => {
      // Validate file type
      if (!['image/jpeg', 'image/png'].includes(file.type)) {
        toast.error(`${file.name} is not JPG or PNG format`);
        return;
      }

      // Validate file size (5MB max)
      if (file.size > 5 * 1024 * 1024) {
        toast.error(`${file.name} exceeds 5MB limit`);
        return;
      }

      // Create preview
      const reader = new FileReader();
      reader.onload = (event) => {
        setUploadedFiles((prev) => [
          ...prev,
          {
            name: file.name,
            preview: event.target?.result as string,
            type: file.type,
          },
        ]);
      };
      reader.readAsDataURL(file);
    });
  };

  // Remove uploaded file
  const removeFile = (index: number) => {
    setUploadedFiles((prev) => prev.filter((_, i) => i !== index));
  };

  // Check for duplicate reports
  const checkDuplicateReports = () => {
    const reports = JSON.parse(localStorage.getItem('citizen_reports') || '[]');
    const now = Date.now();
    const oneHourAgo = now - 60 * 60 * 1000;

    const isDuplicate = reports.some(
      (report: any) =>
        report.category === formData.category &&
        Math.abs(report.latitude - formData.latitude) < 0.01 &&
        Math.abs(report.longitude - formData.longitude) < 0.01 &&
        new Date(report.submittedAt).getTime() > oneHourAgo
    );

    if (isDuplicate) {
      setDuplicateWarning({
        exists: true,
        message: 'A similar report was recently submitted for this location.',
      });
    } else {
      setDuplicateWarning({ exists: false, message: '' });
    }
  };

  // Apply AI suggestion
  const applySuggestion = (type: 'category' | 'severity' | 'title', value: string) => {
    setFormData((prev) => ({
      ...prev,
      [type === 'title' ? 'title' : type]: value,
    }));
    toast.success(`${type} updated from suggestion`);
  };

  // Handle final submission
  const handleFinalSubmit = () => {
    if (!formData.category || !formData.title || !formData.description) {
      toast.error('Please fill in all required fields');
      return;
    }

    // Check for duplicates before showing confirmation
    checkDuplicateReports();

    setShowConfirmation(true);
  };

  // Confirm and save report
  const confirmAndSave = () => {
    const newReport = {
      id: `RPT-${Date.now()}`,
      ...formData,
      imageCount: uploadedFiles.length,
      images: uploadedFiles,
      status: 'Submitted',
      verificationStatus: 'new',
      submittedBy: user?.name || 'Anonymous',
      submittedAt: new Date().toISOString(),
    };

    // Persist using centralized storage helper which normalizes and protects parsing
    const updated = addCitizenReport(newReport);

    logAuditEvent({
      user: user?.email ?? 'Anonymous',
      role: user?.role,
      action: 'Incident Report Submitted',
      target: newReport.title,
      details: `Report submitted with ID ${newReport.id}`,
      status: 'Success',
      module: 'Reporting System',
    });

    toast.success('Report submitted successfully', {
      description: `Tracking ID: ${newReport.id}`,
    });

    // Clear form
    setFormData({
      category: '',
      title: '',
      description: '',
      location: '',
      severity: '',
      incidentDate: '',
      incidentTime: '',
      latitude: 0,
      longitude: 0,
    });
    setUploadedFiles([]);
    setShowConfirmation(false);
    setDuplicateWarning({ exists: false, message: '' });
    setAiSuggestions({});
    setNearestMpa(null);

    // Navigate to My Reports
    navigate('/dashboard/my-reports');
  };

  return (
    <div className="relative z-10 w-full">
      <div className="mx-auto max-w-7xl">
        {/* Header with Back Button */}
        <div className="mb-6">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => navigate('/dashboard/map-viewer')}
            className="mb-3 gap-2"
          >
            <ArrowLeft className="h-4 w-4" />
            Back to Map Viewer
          </Button>
          <h1 className="text-3xl font-bold text-gray-900">Report Environmental Issue</h1>
          <p className="mt-2 text-gray-600">Help protect our marine areas by reporting concerns</p>
        </div>

        {/* Info Alert */}
        <div className="mb-6 rounded-lg border border-blue-200 bg-blue-50 p-4">
          <div className="flex items-start gap-3">
            <Info className="h-5 w-5 text-blue-600 flex-shrink-0 mt-0.5" />
            <div>
              <p className="font-medium text-blue-900">Important Information</p>
              <p className="mt-1 text-sm text-blue-800">
                Your report will be reviewed by administrators and forwarded to the appropriate office.
                You can track the status of your submission under "My Reports".
              </p>
            </div>
          </div>
        </div>

        {/* Duplicate Warning Alert */}
        {duplicateWarning.exists && (
          <div className="mb-6 rounded-lg border border-amber-200 bg-amber-50 p-4">
            <div className="flex items-start gap-3">
              <AlertTriangle className="h-5 w-5 text-amber-600 flex-shrink-0 mt-0.5" />
              <div>
                <p className="font-medium text-amber-900">Potential Duplicate Report</p>
                <p className="mt-1 text-sm text-amber-800">{duplicateWarning.message}</p>
              </div>
            </div>
          </div>
        )}

        {/* Main Content - Form and Map */}
        <div className="grid gap-6 lg:grid-cols-2">
          {/* Report Form */}
          <div className="space-y-6">
            <Card>
              <CardHeader>
                <CardTitle>Issue Details</CardTitle>
                <CardDescription>Provide information about the environmental concern</CardDescription>
              </CardHeader>
              <CardContent>
                <div className="space-y-5">
                  {/* Category and Severity Row */}
                  <div className="grid gap-4 sm:grid-cols-2">
                    {/* Category */}
                    <div className="space-y-2">
                      <Label htmlFor="category" className="text-base font-medium">
                        Issue Type *
                      </Label>
                      <Select
                        value={formData.category || undefined}
                        onValueChange={(v) => setFormData({ ...formData, category: v })}
                        required
                      >
                        <SelectTrigger id="category" className="h-11">
                          <SelectValue placeholder="Select issue type" />
                        </SelectTrigger>
                        <SelectContent>
                          {categories.map((cat) => (
                            <SelectItem key={cat || 'unknown'} value={cat || 'unknown'}>
                              {cat}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>

                    {/* Severity */}
                    <div className="space-y-2">
                      <Label htmlFor="severity" className="text-base font-medium">
                        Severity
                      </Label>
                      <Select value={formData.severity || undefined} onValueChange={(v) => setFormData({ ...formData, severity: v })}>
                        <SelectTrigger id="severity" className="h-11">
                          <SelectValue placeholder="Select severity" />
                        </SelectTrigger>
                        <SelectContent>
                          {severityOptions.map((sev) => (
                            <SelectItem key={sev || 'unknown'} value={sev || 'unknown'}>
                              {sev}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  </div>

                  {/* Title */}
                  <div className="space-y-2">
                    <Label htmlFor="title" className="text-base font-medium">
                      Title *
                    </Label>
                    <Input
                      id="title"
                      value={formData.title}
                      onChange={(e) => setFormData({ ...formData, title: e.target.value })}
                      placeholder="e.g., Illegal fishing nets spotted near coral reef"
                      required
                      className="h-11"
                    />
                  </div>

                  {/* Description */}
                  <div className="space-y-2">
                    <Label htmlFor="description" className="text-base font-medium">
                      Description *
                    </Label>
                    <Textarea
                      id="description"
                      value={formData.description}
                      onChange={(e) => {
                        setFormData({ ...formData, description: e.target.value });
                        // Update AI suggestions as user types
                        getAiSuggestions(e.target.value);
                      }}
                      placeholder="Provide detailed information about what you observed, when it happened, and any other relevant details..."
                      rows={6}
                      required
                      className="resize-none"
                    />
                  </div>

                  {/* Incident Date and Time */}
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div className="space-y-2">
                      <Label htmlFor="incidentDate" className="text-base font-medium">
                        Incident Date
                      </Label>
                      <Input
                        id="incidentDate"
                        type="date"
                        value={formData.incidentDate}
                        onChange={(e) => setFormData({ ...formData, incidentDate: e.target.value })}
                        className="h-11"
                      />
                    </div>

                    <div className="space-y-2">
                      <Label htmlFor="incidentTime" className="text-base font-medium">
                        Incident Time
                      </Label>
                      <Input
                        id="incidentTime"
                        type="time"
                        value={formData.incidentTime}
                        onChange={(e) => setFormData({ ...formData, incidentTime: e.target.value })}
                        className="h-11"
                      />
                    </div>
                  </div>

                  {/* Location */}
                  <div className="space-y-2">
                    <Label htmlFor="location" className="text-base font-medium">
                      Location
                    </Label>
                    <div className="flex gap-2">
                      <Input
                        id="location"
                        value={formData.location}
                        onChange={(e) => setFormData({ ...formData, location: e.target.value })}
                        placeholder="e.g., Near Tubbataha Reef, coordinates from map"
                        className="h-11"
                      />
                      <Button type="button" size="icon" variant="outline" className="h-11 w-11">
                        <MapPin className="h-4 w-4" />
                      </Button>
                    </div>
                    <p className="text-xs text-gray-500">Click the map on the right to select a location</p>
                  </div>

                  {/* Photo Upload */}
                  <div className="space-y-2">
                    <Label className="text-base font-medium">
                      Attach Photos (Optional)
                    </Label>
                    <Button type="button" variant="outline" className="w-full gap-2 h-11" asChild>
                      <label>
                        <Camera className="h-4 w-4" />
                        Upload Photos ({uploadedFiles.length}/3 files)
                        <input
                          type="file"
                          multiple
                          accept="image/jpeg,image/png"
                          onChange={handleFileUpload}
                          className="hidden"
                        />
                      </label>
                    </Button>
                    <p className="text-xs text-gray-500">Supported formats: JPG, PNG (max 5MB each)</p>

                    {/* Photo Previews */}
                    {uploadedFiles.length > 0 && (
                      <div className="grid gap-3 grid-cols-3 mt-3">
                        {uploadedFiles.map((file, idx) => (
                          <div key={idx} className="relative group rounded-lg overflow-hidden border border-gray-200">
                            <img
                              src={file.preview}
                              alt={file.name}
                              className="w-full h-24 object-cover"
                            />
                            <button
                              type="button"
                              onClick={() => removeFile(idx)}
                              className="absolute top-1 right-1 bg-red-600 hover:bg-red-700 text-white p-1 rounded opacity-0 group-hover:opacity-100 transition"
                            >
                              <X className="h-4 w-4" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </CardContent>
            </Card>

            {/* AI Report Assistant Card */}
            <Card className="border-blue-200 bg-blue-50">
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-blue-900">
                  <Lightbulb className="h-5 w-5 text-blue-600" />
                  AI Report Assistant
                </CardTitle>
                <CardDescription className="text-blue-700">
                  Based on your description, we have some suggestions
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                {aiSuggestions.category || aiSuggestions.severity || (aiSuggestions.title && !formData.title) ? (
                  <>
                    {aiSuggestions.category && (
                      <div className="flex items-center justify-between gap-2 p-3 bg-white rounded border border-blue-200">
                        <div>
                          <p className="text-sm font-medium text-gray-900">Suggested Category</p>
                          <p className="text-sm text-gray-600">{aiSuggestions.category}</p>
                        </div>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => applySuggestion('category', aiSuggestions.category!)}
                        >
                          Apply
                        </Button>
                      </div>
                    )}

                    {aiSuggestions.severity && (
                      <div className="flex items-center justify-between gap-2 p-3 bg-white rounded border border-blue-200">
                        <div>
                          <p className="text-sm font-medium text-gray-900">Suggested Severity</p>
                          <p className="text-sm text-gray-600">{aiSuggestions.severity}</p>
                        </div>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => applySuggestion('severity', aiSuggestions.severity!)}
                        >
                          Apply
                        </Button>
                      </div>
                    )}

                    {aiSuggestions.title && !formData.title && (
                      <div className="flex items-center justify-between gap-2 p-3 bg-white rounded border border-blue-200">
                        <div>
                          <p className="text-sm font-medium text-gray-900">Suggested Title</p>
                          <p className="text-sm text-gray-600 truncate">{aiSuggestions.title}</p>
                        </div>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => applySuggestion('title', aiSuggestions.title!)}
                        >
                          Apply
                        </Button>
                      </div>
                    )}
                  </>
                ) : (
                  <p className="text-sm text-gray-600">AI suggestions will appear as you type your report.</p>
                )}
              </CardContent>
            </Card>

            {/* Action Buttons */}
            <div className="flex flex-col gap-2 sm:flex-row">
              <Button
                type="button"
                onClick={handleFinalSubmit}
                className="flex-1 gap-2 h-12 bg-green-600 hover:bg-green-700"
              >
                <Send className="h-5 w-5" />
                Review & Submit
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => navigate('/dashboard')}
                className="sm:w-32 h-12"
              >
                Cancel
              </Button>
            </div>
          </div>

          {/* Right Column: Map and MPA Info */}
          <div className="space-y-6">
            {/* Map Selector */}
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <MapPin className="h-5 w-5 text-blue-600" />
                  Select Location on Map
                </CardTitle>
                <CardDescription>Click on the map to mark the issue location (optional)</CardDescription>
              </CardHeader>
              <CardContent>
                <div className="relative h-[400px] lg:h-[500px] overflow-hidden rounded-lg border border-gray-200 shadow-sm bg-gray-100">
                  <SimpleMapView onCoordinateClick={handleMapCoordinateClick} />
                </div>
                <div className="mt-4 space-y-2">
                  <p className="text-sm font-medium text-gray-700">How to use the map:</p>
                  <ul className="space-y-1 text-sm text-gray-600">
                    <li>• Click on the map to select the location of the issue</li>
                    <li>• Zoom in/out for better precision</li>
                    <li>• The coordinates will be added to the location field</li>
                  </ul>
                </div>
              </CardContent>
            </Card>

            {/* Nearest MPA Information */}
            {nearestMpa && (
              <Card className="border-green-200 bg-green-50">
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-green-900">
                    <Zap className="h-5 w-5 text-green-600" />
                    Nearest MPA
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-2">
                  <div>
                    <p className="text-sm font-medium text-gray-600">Name</p>
                    <p className="text-base font-semibold text-gray-900">{nearestMpa.name}</p>
                  </div>
                  <div>
                    <p className="text-sm font-medium text-gray-600">Zone Type</p>
                    <p className="text-base font-semibold text-gray-900 capitalize">{nearestMpa.type.replace('-', ' ')}</p>
                  </div>
                  <div>
                    <p className="text-sm font-medium text-gray-600">Barangay</p>
                    <p className="text-base font-semibold text-gray-900">{nearestMpa.barangay}</p>
                  </div>
                </CardContent>
              </Card>
            )}
          </div>
        </div>

        {/* Submission Confirmation Dialog */}
        <Dialog open={showConfirmation} onOpenChange={setShowConfirmation}>
          <DialogContent className="max-w-lg">
            <DialogHeader>
              <DialogTitle>Confirm Report Submission</DialogTitle>
              <DialogDescription>
                Please review the details of your report before submitting
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-4 my-6 max-h-[60vh] overflow-y-auto">
              <div className="space-y-3 p-4 bg-gray-50 rounded-lg">
                <div>
                  <p className="text-sm font-medium text-gray-600">Category</p>
                  <p className="text-base font-semibold text-gray-900">{formData.category}</p>
                </div>
                {formData.severity && (
                  <div>
                    <p className="text-sm font-medium text-gray-600">Severity</p>
                    <p className="text-base font-semibold text-gray-900">{formData.severity}</p>
                  </div>
                )}
                <div>
                  <p className="text-sm font-medium text-gray-600">Title</p>
                  <p className="text-base font-semibold text-gray-900">{formData.title}</p>
                </div>
                <div>
                  <p className="text-sm font-medium text-gray-600">Location</p>
                  <p className="text-base font-semibold text-gray-900">{formData.location || 'Not specified'}</p>
                </div>
                {formData.incidentDate && (
                  <div>
                    <p className="text-sm font-medium text-gray-600">Incident Date</p>
                    <p className="text-base font-semibold text-gray-900">{formData.incidentDate}</p>
                  </div>
                )}
                {uploadedFiles.length > 0 && (
                  <div>
                    <p className="text-sm font-medium text-gray-600">Attached Images</p>
                    <p className="text-base font-semibold text-gray-900">{uploadedFiles.length} file(s)</p>
                  </div>
                )}
              </div>

              {duplicateWarning.exists && (
                <Alert className="border-amber-200 bg-amber-50">
                  <AlertTriangle className="h-4 w-4 text-amber-600" />
                  <AlertTitle className="text-amber-900">Duplicate Warning</AlertTitle>
                  <AlertDescription className="text-amber-800">
                    {duplicateWarning.message}
                  </AlertDescription>
                </Alert>
              )}
            </div>

            <DialogFooter className="flex gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setShowConfirmation(false)}
              >
                Go Back
              </Button>
              <Button
                type="button"
                onClick={confirmAndSave}
                className="bg-green-600 hover:bg-green-700"
              >
                Confirm & Submit
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Mobile Sticky Submit Button */}
        <div className="lg:hidden fixed bottom-0 left-0 right-0 p-4 bg-white border-t border-gray-200 shadow-lg z-50">
          <Button
            onClick={handleFinalSubmit}
            className="w-full gap-2 h-12 bg-green-600 hover:bg-green-700"
          >
            <Send className="h-5 w-5" />
            Review & Submit
          </Button>
        </div>
      </div>
    </div>
  );
}

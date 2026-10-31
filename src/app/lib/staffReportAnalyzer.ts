/**
 * Staff Report Analysis Engine
 * Rule-based AI simulation for report clustering, duplicate detection,
 * priority scoring, and intelligent summary generation.
 */

export interface Report {
  id: string;
  category: string;
  title: string;
  description: string;
  location: string;
  status: string;
  severity: string;
  incidentDate: string;
  incidentTime: string;
  latitude: number;
  longitude: number;
  submittedBy: string;
  submittedAt: string;
  staffNotes?: string;
  verificationStatus?: string;
}

export interface ReportCluster {
  clusterId: string;
  reportIds: string[];
  clusterSize: number;
  clusterRiskLevel: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  commonKeywords: string[];
  primaryCategory: string;
  timeRange: { start: string; end: string };
  locationCenter?: { lat: number; lng: number };
  clusterType?: 'existing cluster' | 'emerging cluster' | 'isolated low-risk';
  clusterConfidence?: number; // 0-1
}

export interface DuplicateAnalysis {
  isDuplicate: boolean;
  similarityScore: number; // 0-1
  similarReportIds: string[];
  matchReasons: string[];
}

export interface PriorityAnalysis {
  priorityScore: number; // 0-100
  priorityLevel: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  riskFactors: string[];
}

export interface AISummary {
  summaryText: string;
  keySignals: string[];
  clusterInfo?: string;
  duplicateWarning?: string;
}

// ============================================================================
// UTILITY FUNCTIONS
// ============================================================================

/**
 * Simple string similarity using keyword overlap (Jaccard index)
 */
function calculateStringSimilarity(str1: string, str2: string): number {
  // Use keyword-based Jaccard similarity for higher sensitivity
  const kws1 = new Set(extractKeywords(str1));
  const kws2 = new Set(extractKeywords(str2));

  if (kws1.size === 0 && kws2.size === 0) return 1;
  if (kws1.size === 0 || kws2.size === 0) return 0;

  const intersection = new Set([...kws1].filter((w) => kws2.has(w)));
  const union = new Set([...kws1, ...kws2]);

  return intersection.size / union.size;
}

/**
 * Extract keywords from text (simple approach)
 */
function extractKeywords(text: string): string[] {
  const keywords = text
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w.length > 3)
    .slice(0, 10);
  return [...new Set(keywords)];
}

/**
 * Calculate location proximity (Euclidean distance in lat/lng space)
 */
function calculateLocationDistance(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const R = 0.008983; // Approximate scaling factor for degrees to km-ish
  const dLat = Math.abs(lat2 - lat1);
  const dLng = Math.abs(lng2 - lng1);
  return Math.sqrt(dLat * dLat + dLng * dLng) * R;
}

/**
 * Check if two reports are within proximity (default 2 km)
 */
function isLocationProximate(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
  proximityKm: number = 2
): boolean {
  if (!lat1 || !lng1 || !lat2 || !lng2) return false;
  return calculateLocationDistance(lat1, lng1, lat2, lng2) < proximityKm;
}

/**
 * Parse and compare dates
 */
function daysDifference(date1Str: string, date2Str: string): number {
  try {
    const d1 = new Date(date1Str);
    const d2 = new Date(date2Str);
    return Math.abs(Math.floor((d2.getTime() - d1.getTime()) / (1000 * 60 * 60 * 24)));
  } catch {
    return 999;
  }
}

/**
 * Get category weight for priority scoring
 */
function getCategoryWeight(category: string): number {
  const weights: Record<string, number> = {
    'Illegal Fishing': 100,
    'Marine Pollution': 85,
    Oil: 90,
    'Oil Spill': 90,
    'Coral Damage': 70,
    'Wildlife Disturbance': 60,
    'Other Environmental Issue': 40,
  };
  return weights[category] ?? 40;
}

/**
 * Extract severity keywords from description
 */
function extractSeverityKeywords(description: string): string[] {
  const highSeverity = [
    'dynamite',
    'cyanide',
    'oil',
    'spill',
    'emergency',
    'urgent',
    'critical',
    'dead',
    'massive',
    'severe',
  ];
  const lowerDesc = description.toLowerCase();
  return highSeverity.filter((kw) => lowerDesc.includes(kw));
}

/**
 * Score severity based on keywords
 */
function calculateSeverityScore(description: string, severity: string): number {
  let score = 0;

  // Base on selected severity level
  const severityMap: Record<string, number> = {
    Critical: 95,
    High: 70,
    Medium: 40,
    Low: 20,
  };
  score = severityMap[severity] ?? 30;

  // Boost if high-risk keywords found
  const highRiskKeywords = extractSeverityKeywords(description);
  score += highRiskKeywords.length * 10;

  return Math.min(score, 100);
}

// ============================================================================
// CLUSTERING SYSTEM
// ============================================================================

/**
 * Group reports into clusters
 */
export function clusterReports(reports: Report[]): ReportCluster[] {
  if (reports.length === 0) return [];

  const clusters: ReportCluster[] = [];
  const clusteredIds = new Set<string>();

  for (const report of reports) {
    if (clusteredIds.has(report.id)) continue;

    const clusterMembers = [report];
    clusteredIds.add(report.id);

    // Find similar reports
    for (const other of reports) {
      if (clusteredIds.has(other.id) || other.id === report.id) continue;

      let shouldCluster = false;

      // Category match
      if (report.category === other.category) {
        shouldCluster = true;
      }

      // Keyword overlap (>40%)
      const similarity = calculateStringSimilarity(
        report.description,
        other.description
      );
      if (similarity > 0.4) {
        shouldCluster = true;
      }

      // Location proximity
      if (
        report.latitude &&
        report.longitude &&
        other.latitude &&
        other.longitude
      ) {
        if (
          isLocationProximate(
            report.latitude,
            report.longitude,
            other.latitude,
            other.longitude,
            3
          )
        ) {
          shouldCluster = true;
        }
      }

      // Time proximity (same day or next day)
      const daysDiff = daysDifference(report.submittedAt, other.submittedAt);
      if (daysDiff <= 1) {
        shouldCluster = true;
      }

      if (shouldCluster) {
        clusterMembers.push(other);
        clusteredIds.add(other.id);
      }
    }

    // Determine cluster risk level
    const riskScores = clusterMembers.map((r) =>
      calculateSeverityScore(r.description, r.severity)
    );
    const maxRisk = Math.max(...riskScores);

    let clusterRiskLevel: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL' = 'LOW';
    if (maxRisk >= 80) clusterRiskLevel = 'CRITICAL';
    else if (maxRisk >= 60) clusterRiskLevel = 'HIGH';
    else if (maxRisk >= 40) clusterRiskLevel = 'MEDIUM';

    // Extract cluster keywords
    const allKeywords: string[] = [];
    clusterMembers.forEach((r) => {
      allKeywords.push(...extractKeywords(r.description));
    });
    const commonKeywords = [...new Set(allKeywords)].slice(0, 5);

    // Calculate time range
    const dates = clusterMembers.map((r) => new Date(r.submittedAt));
    const timeRange = {
      start: new Date(Math.min(...dates.map((d) => d.getTime())))
        .toISOString()
        .split('T')[0],
      end: new Date(Math.max(...dates.map((d) => d.getTime())))
        .toISOString()
        .split('T')[0],
    };

    // Calculate location center if available
    const withCoords = clusterMembers.filter((r) => r.latitude && r.longitude);
    const locationCenter =
      withCoords.length > 0
        ? {
            lat:
              withCoords.reduce((sum, r) => sum + r.latitude, 0) /
              withCoords.length,
            lng:
              withCoords.reduce((sum, r) => sum + r.longitude, 0) /
              withCoords.length,
          }
        : undefined;

    // Determine cluster type and confidence
    const strongKeywords = [
      'illegal fishing',
      'multiple boats',
      'nets',
      'coral damage',
      'oil spill',
      'dying fish',
      'reef disturbance',
    ];

    const memberText = clusterMembers.map((r) => `${r.title} ${r.description}`.toLowerCase()).join(' ');
    const foundStrong = strongKeywords.filter((kw) => memberText.includes(kw)).length;

    let clusterType: 'existing cluster' | 'emerging cluster' | 'isolated low-risk' = 'isolated low-risk';
    let clusterConfidence = 0.2;

    if (clusterMembers.length > 1) {
      clusterType = 'existing cluster';
      // confidence based on maxRisk and keyword signal
      clusterConfidence = Math.min(1, (maxRisk / 100) * 0.7 + Math.min(commonKeywords.length, 5) / 5 * 0.3 + (foundStrong > 0 ? 0.1 : 0));
    } else {
      // Single-member cluster: check for emerging signals
      if (foundStrong > 0) {
        clusterType = 'emerging cluster';
        clusterConfidence = Math.min(0.95, 0.6 + foundStrong * 0.1 + (maxRisk / 100) * 0.2);
      } else if (maxRisk >= 60) {
        clusterType = 'emerging cluster';
        clusterConfidence = Math.min(0.85, 0.6 + (maxRisk - 60) / 100);
      } else {
        clusterType = 'isolated low-risk';
        clusterConfidence = Math.min(0.4, 0.2 + (maxRisk / 100) * 0.2);
      }
    }

    clusters.push({
      clusterId: `CLUSTER-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
      reportIds: clusterMembers.map((r) => r.id),
      clusterSize: clusterMembers.length,
      clusterRiskLevel,
      commonKeywords,
      primaryCategory: report.category,
      timeRange,
      locationCenter,
      clusterType,
      clusterConfidence,
    });
  }

  return clusters;
}

// ============================================================================
// DUPLICATE DETECTION
// ============================================================================

/**
 * Detect duplicates for a single report
 */
export function detectDuplicates(
  report: Report,
  allReports: Report[]
): DuplicateAnalysis {
  const similarReportIds: string[] = [];
  const matchReasons: string[] = [];
  let maxSimilarity = 0;

  for (const other of allReports) {
    if (other.id === report.id) continue;

    let similarity = 0;
    const reasons: string[] = [];

    // Category match (40% weight)
    if (report.category === other.category) {
      similarity += 0.4;
      reasons.push('same_category');
    }

    // Description similarity (40% weight)
    const descSimilarity = calculateStringSimilarity(
      report.description,
      other.description
    );
    similarity += descSimilarity * 0.4;
    if (descSimilarity > 0.3) {
      reasons.push('similar_description');
    }

    // Location proximity (20% weight)
    if (
      report.latitude &&
      report.longitude &&
      other.latitude &&
      other.longitude
    ) {
      if (
        isLocationProximate(
          report.latitude,
          report.longitude,
          other.latitude,
          other.longitude,
          1
        )
      ) {
        similarity += 0.2;
        reasons.push('nearby_location');
      }
    }

    // Time proximity (same day)
    const daysDiff = daysDifference(report.submittedAt, other.submittedAt);
    if (daysDiff === 0) {
      similarity += 0.1;
      reasons.push('same_day');
    }

    // Collect matches even for weaker similarities so we can report related incidents
    if (similarity >= 0.3) {
      similarReportIds.push(other.id);
      matchReasons.push(...reasons);
      maxSimilarity = Math.max(maxSimilarity, similarity);
    }
  }

  return {
    isDuplicate: maxSimilarity > 0.6, // strong duplicate only when >0.6
    similarityScore: maxSimilarity,
    similarReportIds,
    matchReasons: [...new Set(matchReasons)],
  };
}

// ============================================================================
// INPUT VALIDATION / QUALITY GATE
// ============================================================================

function isRepeatedChars(s: string): boolean {
  if (!s) return false;
  // If more than 60% of characters are the same
  const chars = s.replace(/\s+/g, '');
  if (chars.length === 0) return true;
  const freq: Record<string, number> = {};
  for (const ch of chars) freq[ch] = (freq[ch] || 0) + 1;
  const max = Math.max(...Object.values(freq));
  return max / chars.length > 0.6;
}

function countVowelWords(text: string): number {
  const words = (text || '').toLowerCase().split(/\s+/).filter(Boolean);
  return words.filter((w) => /[aeiou]/.test(w)).length;
}

function validateReportInput(report: Report): { isValid: boolean; confidence: number; reason?: string } {
  const text = ((report.title || '') + ' ' + (report.description || '')).trim();
  if (!text || text.length < 10) {
    return { isValid: false, confidence: 0.1, reason: 'too_short' };
  }

  // Very short descriptions
  if ((report.description || '').trim().length < 10) {
    return { isValid: false, confidence: 0.1, reason: 'description_too_short' };
  }

  // Repeated characters or low variety
  if (isRepeatedChars(text)) {
    return { isValid: false, confidence: 0.05, reason: 'repeated_chars' };
  }

  const words = text.toLowerCase().split(/\s+/).filter((w) => w.length > 1);
  const wordCount = words.length;
  const vowelWordCount = countVowelWords(text);

  // If almost no words with vowels, likely gibberish
  if (wordCount > 0 && vowelWordCount / wordCount < 0.4) {
    return { isValid: false, confidence: 0.08, reason: 'no_vowels' };
  }

  // If too few meaningful words, mark as vague
  if (wordCount < 3) {
    return { isValid: false, confidence: 0.2, reason: 'not_enough_words' };
  }

  // Determine confidence for valid/vague inputs
  // Word count and description length increase confidence
  const len = text.length;
  const uniqueWords = new Set(words).size;
  let confidence = Math.min(1, (Math.min(len, 400) / 400) * 0.6 + Math.min(uniqueWords, 10) / 10 * 0.4);

  // Map to ranges: ensure vague maps between 0.3-0.6, valid >=0.6
  if (wordCount >= 5 && len >= 30 && vowelWordCount / wordCount > 0.5) {
    confidence = Math.max(confidence, 0.6);
  } else if (wordCount >= 3) {
    // vague
    confidence = Math.max(confidence, 0.35);
    confidence = Math.min(confidence, 0.6);
  }

  return { isValid: confidence >= 0.3, confidence };
}

// ============================================================================
// Time classification helper
// ============================================================================
function getTimeCategory(submittedAt: string) {
  const now = Date.now();
  const then = new Date(submittedAt).getTime();
  const diffMs = Math.max(0, now - then);
  const diffMinutes = Math.floor(diffMs / (1000 * 60));
  const diffHours = diffMinutes / 60;

  if (diffHours <= 1) {
    return { category: 'IMMEDIATE', label: 'Active incident (real-time reporting window)', diffMinutes, diffHours };
  }
  if (diffHours > 1 && diffHours <= 24) {
    return { category: 'RECENT', label: 'Recent incident (same-day activity)', diffMinutes, diffHours };
  }
  if (diffHours > 24 && diffHours <= 72) {
    return { category: 'SHORT-TERM', label: 'Ongoing incident window', diffMinutes, diffHours };
  }
  return { category: 'HISTORICAL', label: 'Historical record', diffMinutes, diffHours };
}

// ============================================================================
// PRIORITY / RISK SCORING
// ============================================================================

/**
 * Compute priority score for a report
 */
export function computePriorityScore(
  report: Report,
  allReports: Report[]
): PriorityAnalysis {
  let score = 0;
  const riskFactorMap: Record<string, string> = {};

  const addRiskFactor = (key: string, text: string) => {
    if (!riskFactorMap[key]) {
      riskFactorMap[key] = text;
    }
  };

  // 1. Severity keywords (up to 40 points)
  const severityScore = calculateSeverityScore(report.description, report.severity);
  const severityContribution = (severityScore / 100) * 40;
  score += severityContribution;
  const highRiskKeywords = extractSeverityKeywords(report.description);
  if (severityScore >= 70) {
    addRiskFactor(
      'severity_keywords',
      `High severity keywords detected (${highRiskKeywords.join(', ') || 'keywords present'})`
    );
  }

  // 2. Category weight (up to 35 points)
  const categoryWeight = getCategoryWeight(report.category);
  const categoryContribution = (categoryWeight / 100) * 35;
  score += categoryContribution;
  if (categoryWeight >= 85) {
    addRiskFactor('category_weight', `Category indicates high-risk activity (${report.category})`);
  }

  // 3. Cluster size (up to 15 points)
  const cluster = clusterReports(allReports).find((c) => c.reportIds.includes(report.id));
  if (cluster && cluster.clusterSize > 1) {
    const clusterBoost = Math.min((cluster.clusterSize - 1) * 3, 15);
    score += clusterBoost;
    addRiskFactor(
      'cluster_membership',
      `Part of cluster ${cluster.clusterId} with ${cluster.clusterSize} reports (type: ${cluster.clusterType || 'unknown'})`
    );
    if (typeof cluster.clusterConfidence === 'number') {
      addRiskFactor(
        'cluster_confidence',
        `Cluster confidence: ${(cluster.clusterConfidence * 100).toFixed(0)}%`
      );
    }
  }

  // Behavioral signals (nets, boats, group activity)
  const descLower = `${report.title} ${report.description}`.toLowerCase();
  const behaviorSignals: string[] = [];
  if (/(multiple\s+boats|multiple boats|\bboats?\b)/.test(descLower)) behaviorSignals.push('multiple boats');
  if (/\bnet(s)?\b/.test(descLower) || /fishing gear/.test(descLower)) behaviorSignals.push('nets/fishing gear');
  if (/(dynamite|cyanide)/.test(descLower)) behaviorSignals.push('illegal fishing methods (dynamite/cyanide)');
  if (behaviorSignals.length > 0) {
    addRiskFactor(
      'behavior_signals',
      `Multiple illegal fishing indicators detected (${behaviorSignals.join(', ')})`
    );
    score += Math.min(10, behaviorSignals.length * 6);
  }

  // Environmental context signals (coral reef, MPA, ecosystem sensitivity)
  const envSignals: string[] = [];
  if (/\b(coral|reef|reef damage|coral damage)\b/.test(descLower)) envSignals.push('coral reef');
  if (/\bmpa\b|marine protected|protected area|sanctuary/.test(descLower)) envSignals.push('MPA/Protected Area');
  if (/seagrass|mangrove|ecosystem/.test(descLower)) envSignals.push('sensitive ecosystem');
  if (envSignals.length > 0) {
    addRiskFactor(
      'environment_context',
      `Environmental context: ${envSignals.join(', ')} mentioned, increasing sensitivity`
    );
    score += Math.min(15, envSignals.length * 6);
  }

  // 4. Temporal signals: compute exact time category from submittedAt
  const timeInfo = getTimeCategory(report.submittedAt);
  let timePhrase = '';
  if (timeInfo.diffMinutes <= 60) {
    timePhrase = `${timeInfo.diffMinutes} minute${timeInfo.diffMinutes !== 1 ? 's' : ''}`;
  } else {
    const hrs = Math.round(timeInfo.diffHours * 10) / 10;
    timePhrase = `${hrs} hour${hrs !== 1 ? 's' : ''}`;
  }
  let timeRiskLabel = `Reported within ${timePhrase} (${timeInfo.label})`;
  if (cluster && timeInfo.category === 'RECENT') {
    timeRiskLabel = `Reported within ${timePhrase} (Recent incident within cluster activity)`;
  } else if (cluster && timeInfo.category === 'SHORT-TERM') {
    timeRiskLabel = `Reported within ${timePhrase} (Ongoing incident window within cluster)`;
  }
  addRiskFactor('time_category', timeRiskLabel);

  if (timeInfo.category === 'IMMEDIATE') {
    score += 10;
  } else if (cluster) {
    if (timeInfo.category === 'RECENT') {
      score += 7;
    } else if (timeInfo.category === 'SHORT-TERM') {
      score += 4;
    }
  }

  // Determine priority level
  let priorityLevel: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL' = 'LOW';
  if (score >= 80) priorityLevel = 'CRITICAL';
  else if (score >= 60) priorityLevel = 'HIGH';
  else if (score >= 40) priorityLevel = 'MEDIUM';

  const riskFactors = Object.values(riskFactorMap);

  return {
    priorityScore: Math.min(Math.round(score), 100),
    priorityLevel,
    riskFactors,
  };
}

// ============================================================================
// AI-LIKE SUMMARY GENERATOR
// ============================================================================

/**
 * Generate intelligent staff summary for a report
 */
export function generateAISummary(
  report: Report,
  allReports: Report[]
): AISummary {
  const keySignals: string[] = [];
  let summaryText = '';

  // Get analyses
  const priority = computePriorityScore(report, allReports);
  const duplicates = detectDuplicates(report, allReports);
  const clusters = clusterReports(allReports);
  const cluster = clusters.find((c) => c.reportIds.includes(report.id));

  // Build key signals
  if (priority.priorityLevel === 'CRITICAL') {
    keySignals.push('⚠️ CRITICAL');
  } else if (priority.priorityLevel === 'HIGH') {
    keySignals.push('⚠️ HIGH PRIORITY');
  }

  if (duplicates.isDuplicate) {
    keySignals.push(`📋 ${duplicates.similarReportIds.length} similar reports`);
  }

  if (cluster && cluster.clusterSize > 1) {
    keySignals.push(`📍 Cluster of ${cluster.clusterSize}`);
  }

  if (priority.riskFactors.length > 0) {
    keySignals.push(...priority.riskFactors.slice(0, 2));
  }

  // Build summary text
  if (cluster && cluster.clusterSize > 3) {
    summaryText = `High-concentration incident: ${cluster.clusterSize} reports detected in the same area over ${cluster.timeRange.start} to ${cluster.timeRange.end}. Pattern suggests systematic violation.`;
  } else if (duplicates.isDuplicate && duplicates.similarReportIds.length > 2) {
    summaryText = `Potential duplicate incident: This report closely matches ${duplicates.similarReportIds.length} existing reports with ${(duplicates.similarityScore * 100).toFixed(0)}% similarity.`;
  } else if (cluster && cluster.clusterType === 'existing cluster') {
    summaryText = `Related incident: This is one of ${cluster.clusterSize} similar reports on the same issue. Consider grouping for investigation.`;
  } else if (cluster && cluster.clusterType === 'emerging cluster') {
    // Emerging single-report cluster (no historical cluster found)
    const strongKeywords = ['illegal fishing', 'multiple boats', 'nets', 'coral damage', 'oil spill', 'dying fish', 'reef disturbance'];
    const descLower = `${report.title} ${report.description}`.toLowerCase();
    const found = strongKeywords.filter((kw) => descLower.includes(kw));
    if (found.length > 0) {
      summaryText = `Potential environmental incident detected (${found.join(', ')}). High-risk indicators present. No previous cluster found.`;
    } else if (priority.priorityLevel === 'CRITICAL' || priority.priorityLevel === 'HIGH') {
      summaryText = `High-risk environmental incident detected. No previous cluster found.`;
    } else {
      summaryText = `Single report showing elevated risk. No historical cluster found.`;
    }
  } else {
    // No cluster or isolated low-risk
    if (priority.priorityLevel === 'CRITICAL' || priority.priorityLevel === 'HIGH' || extractSeverityKeywords(report.description).length > 0) {
      summaryText = `Single high-risk incident (no historical cluster found). Recommended immediate review.`;
    } else {
      summaryText = `Low-risk isolated report.`;
    }
  }

  // Add cluster info
  let clusterInfo: string | undefined;
  if (cluster && cluster.clusterSize > 1) {
    clusterInfo = `Part of cluster with ${cluster.clusterSize} reports (Risk: ${cluster.clusterRiskLevel})`;
  }

  // Add duplicate warning
  let duplicateWarning: string | undefined;
  if (duplicates.isDuplicate) {
    duplicateWarning = `${duplicates.similarReportIds.length} similar reports found (${(duplicates.similarityScore * 100).toFixed(0)}% match)`;
  }

  return {
    summaryText,
    keySignals,
    clusterInfo,
    duplicateWarning,
  };
}

/**
 * Batch analyze reports for staff dashboard
 */
export interface ReportAnalysis {
  report: Report;
  isValidReport: boolean;
  confidenceScore: number; // 0-1
  priority: PriorityAnalysis;
  duplicate: DuplicateAnalysis;
  cluster: ReportCluster | undefined;
  summary: AISummary;
}

export function analyzeAllReports(reports: Report[]): ReportAnalysis[] {
  // Run input validation for each report first
  const validationMap: Record<string, { isValid: boolean; confidence: number }> = {};
  for (const r of reports) {
    const v = validateReportInput(r);
    validationMap[r.id] = { isValid: v.isValid, confidence: v.confidence };
  }

  // Only consider valid reports when performing clustering / duplicate detection / scoring context
  const validReports = reports.filter((r) => validationMap[r.id].isValid);
  const clusters = clusterReports(validReports);

  return reports.map((report) => {
    const v = validationMap[report.id];
    if (!v.isValid) {
      // Strict invalid response — do NOT run analysis on low-quality input
      return {
        report,
        isValidReport: false,
        confidenceScore: v.confidence,
        priority: {
          priorityScore: 0,
          priorityLevel: 'LOW',
          riskFactors: [],
        },
        duplicate: {
          isDuplicate: false,
          similarityScore: 0,
          similarReportIds: [],
          matchReasons: [],
        },
        cluster: undefined,
        summary: {
          summaryText: 'Invalid or insufficient report data. Please provide a clear description of the incident.',
          keySignals: ['invalid_input'],
        },
      };
    }

    // For valid reports, run analysis using only validReports as the context
    const priority = computePriorityScore(report, validReports);
    const duplicate = detectDuplicates(report, validReports);
    const cluster = clusters.find((c) => c.reportIds.includes(report.id));
    const summary = generateAISummary(report, validReports);

    return {
      report,
      isValidReport: true,
      confidenceScore: v.confidence,
      priority,
      duplicate,
      cluster,
      summary,
    };
  });
}

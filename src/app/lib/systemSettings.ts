import { useEffect, useState } from 'react';
import { api } from '../api/client';

export const REPORTING_FREQUENCIES = ['Monthly', 'Quarterly', 'Semi-Annual', 'Annual'] as const;
export type ReportingFrequency = typeof REPORTING_FREQUENCIES[number];
export type BasemapStyle = 'street' | 'satellite';
export type CoordinateSystemPreference = 'WGS84' | 'PRS92' | 'UTM51N';

export interface SystemSettings {
  systemInformation: {
    name: string;
    organization: string;
    description: string;
    contactEmail: string;
    contactPhone: string;
    version: string;
  };
  map: {
    defaultBasemap: BasemapStyle;
    defaultCenter: { lat: number; lng: number };
    defaultZoom: number;
    coordinateSystem: CoordinateSystemPreference;
    areaUnit: 'hectares';
  };
  publicMap: {
    defaultBasemap: BasemapStyle;
    showEcosystemLayer: boolean;
    showMpaInformation: boolean;
    showOrdinanceInformation: boolean;
    showConservationOverview: boolean;
  };
  effectiveness: {
    enabledFrequencies: ReportingFrequency[];
    showAssessmentDates?: boolean;
    notifyOnReturnedAssessment?: boolean;
  };
  notifications: {
    boundaryRequests?: boolean;
    ordinanceRequests?: boolean;
    returnedAssessments?: boolean;
    approvalEvents?: boolean;
  };
  /**
   * Researcher target-discovery catalog (Admin settings only; never in the public settings).
   * Ordinance listing is OFF by default: enabling it publishes ordinance numbers and titles.
   */
  researchCatalog?: {
    enabled: boolean;
    listMpas: boolean;
    listOrdinances: boolean;
  };
}

export const DEFAULT_SYSTEM_SETTINGS: SystemSettings = {
  systemInformation: {
    name: 'Puerto Princesa MPA Management System',
    organization: 'Puerto Princesa City Environment and Natural Resources Office',
    description: 'Dynamic management and spatial information system for Puerto Princesa marine protected areas.',
    contactEmail: 'mpa@puertoprincesampa.gov',
    contactPhone: '+63 (48) 434-1234',
    version: '1.0',
  },
  map: {
    defaultBasemap: 'street',
    defaultCenter: { lat: 9.74, lng: 118.74 },
    defaultZoom: 11,
    coordinateSystem: 'WGS84',
    areaUnit: 'hectares',
  },
  publicMap: {
    defaultBasemap: 'street',
    showEcosystemLayer: true,
    showMpaInformation: true,
    showOrdinanceInformation: true,
    showConservationOverview: true,
  },
  effectiveness: {
    enabledFrequencies: [...REPORTING_FREQUENCIES],
    showAssessmentDates: true,
    notifyOnReturnedAssessment: true,
  },
  notifications: {
    boundaryRequests: true,
    ordinanceRequests: true,
    returnedAssessments: true,
    approvalEvents: true,
  },
  researchCatalog: {
    enabled: true,
    listMpas: true,
    listOrdinances: false,
  },
};

let cachedSettings: SystemSettings = DEFAULT_SYSTEM_SETTINGS;
const settingsListeners = new Set<() => void>();
let publicSettingsRequest: Promise<SystemSettings> | null = null;

function updateCachedSettings(raw: Partial<SystemSettings>): SystemSettings {
  cachedSettings = mergeSettings(raw);
  settingsListeners.forEach((listener) => listener());
  return cachedSettings;
}

function subscribeToSystemSettings(listener: () => void): () => void {
  settingsListeners.add(listener);
  return () => settingsListeners.delete(listener);
}

function mergeSettings(raw: Partial<SystemSettings>): SystemSettings {
  return {
    ...DEFAULT_SYSTEM_SETTINGS,
    ...raw,
    systemInformation: { ...DEFAULT_SYSTEM_SETTINGS.systemInformation, ...raw.systemInformation },
    map: { ...DEFAULT_SYSTEM_SETTINGS.map, ...raw.map, defaultCenter: { ...DEFAULT_SYSTEM_SETTINGS.map.defaultCenter, ...raw.map?.defaultCenter } },
    publicMap: { ...DEFAULT_SYSTEM_SETTINGS.publicMap, ...raw.publicMap },
    effectiveness: { ...DEFAULT_SYSTEM_SETTINGS.effectiveness, ...raw.effectiveness },
    notifications: { ...DEFAULT_SYSTEM_SETTINGS.notifications, ...raw.notifications },
    researchCatalog: { ...DEFAULT_SYSTEM_SETTINGS.researchCatalog!, ...raw.researchCatalog },
  };
}

export function loadSystemSettings(): SystemSettings {
  return cachedSettings;
}

export async function refreshSystemSettings(): Promise<SystemSettings> {
  try {
    const settings = await api.get<SystemSettings>('/system-settings/');
    return updateCachedSettings(settings);
  } catch {
    return cachedSettings;
  }
}

export async function fetchPublicSystemSettings(): Promise<SystemSettings> {
  if (!publicSettingsRequest) {
    publicSettingsRequest = api.get<Partial<SystemSettings>>('/system-settings/public/')
      .then(mergeSettings)
      .finally(() => {
        publicSettingsRequest = null;
      });
  }
  return publicSettingsRequest;
}

type WritableSystemSettings = Omit<SystemSettings, 'systemInformation'> & {
  systemInformation: Omit<SystemSettings['systemInformation'], 'version'>;
};

function toWritableSystemSettings(settings: SystemSettings): WritableSystemSettings {
  const { version, ...systemInformation } = settings.systemInformation;
  void version;
  return { ...settings, systemInformation };
}

export async function saveSystemSettings(settings: SystemSettings): Promise<SystemSettings> {
  const response = await api.patch<SystemSettings>('/system-settings/', toWritableSystemSettings(settings));
  return updateCachedSettings(response);
}

export async function resetSystemSettings(): Promise<SystemSettings> {
  const response = await api.patch<SystemSettings>('/system-settings/', toWritableSystemSettings(DEFAULT_SYSTEM_SETTINGS));
  return updateCachedSettings(response);
}

export function useSystemSettings(publicOnly = false): SystemSettings {
  const [settings, setSettings] = useState<SystemSettings>(cachedSettings);

  useEffect(() => {
    let updatedWhileLoading = false;
    const unsubscribe = subscribeToSystemSettings(() => {
      updatedWhileLoading = true;
      setSettings(loadSystemSettings());
    });
    const loadSettings = publicOnly ? fetchPublicSystemSettings : refreshSystemSettings;
    void loadSettings()
      .then((next) => {
        if (!updatedWhileLoading) setSettings(next);
      })
      .catch(() => setSettings(publicOnly ? DEFAULT_SYSTEM_SETTINGS : cachedSettings));
    return unsubscribe;
  }, [publicOnly]);

  return settings;
}

export interface PublicSystemSettingsState {
  settings: SystemSettings;
  loading: boolean;
  error: string | null;
}

export function usePublicSystemSettings(): PublicSystemSettingsState {
  const [state, setState] = useState<PublicSystemSettingsState>({
    settings: DEFAULT_SYSTEM_SETTINGS,
    loading: true,
    error: null,
  });

  useEffect(() => {
    let active = true;
    let updatedWhileLoading = false;
    const unsubscribe = subscribeToSystemSettings(() => {
      updatedWhileLoading = true;
      if (active) setState((current) => ({ ...current, settings: loadSystemSettings() }));
    });
    fetchPublicSystemSettings()
      .then((settings) => {
        if (active && !updatedWhileLoading) setState({ settings, loading: false, error: null });
        else if (active) setState((current) => ({ ...current, loading: false, error: null }));
      })
      .catch((error: unknown) => {
        if (!active) return;
        if (updatedWhileLoading) {
          setState((current) => ({ ...current, loading: false, error: null }));
          return;
        }
        setState({
          settings: DEFAULT_SYSTEM_SETTINGS,
          loading: false,
          error: error instanceof Error ? error.message : "Public settings are unavailable.",
        });
      });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  return state;
}

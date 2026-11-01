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
};

let cachedSettings: SystemSettings = DEFAULT_SYSTEM_SETTINGS;

function mergeSettings(raw: Partial<SystemSettings>): SystemSettings {
  return {
    ...DEFAULT_SYSTEM_SETTINGS,
    ...raw,
    systemInformation: { ...DEFAULT_SYSTEM_SETTINGS.systemInformation, ...raw.systemInformation },
    map: { ...DEFAULT_SYSTEM_SETTINGS.map, ...raw.map, defaultCenter: { ...DEFAULT_SYSTEM_SETTINGS.map.defaultCenter, ...raw.map?.defaultCenter } },
    publicMap: { ...DEFAULT_SYSTEM_SETTINGS.publicMap, ...raw.publicMap },
    effectiveness: { ...DEFAULT_SYSTEM_SETTINGS.effectiveness, ...raw.effectiveness },
    notifications: { ...DEFAULT_SYSTEM_SETTINGS.notifications, ...raw.notifications },
  };
}

export function loadSystemSettings(): SystemSettings {
  return cachedSettings;
}

export async function refreshSystemSettings(): Promise<SystemSettings> {
  try {
    const settings = await api.get<SystemSettings>('/system-settings/');
    cachedSettings = mergeSettings(settings);
    return cachedSettings;
  } catch {
    return cachedSettings;
  }
}

export async function fetchPublicSystemSettings(): Promise<SystemSettings> {
  try {
    const settings = await api.get<Partial<SystemSettings>>('/system-settings/public/');
    return mergeSettings(settings);
  } catch {
    return { ...DEFAULT_SYSTEM_SETTINGS };
  }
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
  cachedSettings = mergeSettings(response);
  return cachedSettings;
}

export async function resetSystemSettings(): Promise<SystemSettings> {
  const response = await api.patch<SystemSettings>('/system-settings/', toWritableSystemSettings(DEFAULT_SYSTEM_SETTINGS));
  cachedSettings = mergeSettings(response);
  return cachedSettings;
}

export function useSystemSettings(publicOnly = false): SystemSettings {
  const [settings, setSettings] = useState<SystemSettings>(cachedSettings);

  useEffect(() => {
    const loadSettings = publicOnly ? fetchPublicSystemSettings : refreshSystemSettings;
    void loadSettings().then(setSettings).catch(() => setSettings(cachedSettings));
  }, [publicOnly]);

  return settings;
}

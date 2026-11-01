import { useEffect, useState } from 'react';
import { Save, Settings } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '../components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card';
import { Input } from '../components/ui/input';
import { Label } from '../components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../components/ui/select';
import { Switch } from '../components/ui/switch';
import { Textarea } from '../components/ui/textarea';
import { DEFAULT_SYSTEM_SETTINGS, REPORTING_FREQUENCIES, loadSystemSettings, refreshSystemSettings, resetSystemSettings, saveSystemSettings } from '../lib/systemSettings';
import type { SystemSettings } from '../lib/systemSettings';

function ToggleRow({ label, description, checked, onChange }: { label: string; description: string; checked: boolean; onChange: (value: boolean) => void }) {
  return (
    <div className="flex items-center justify-between gap-4 border-b border-slate-100 py-3 last:border-0">
      <div>
        <p className="font-medium text-slate-900">{label}</p>
        <p className="text-sm text-slate-500">{description}</p>
      </div>
      <Switch checked={checked} onCheckedChange={onChange} aria-label={label} />
    </div>
  );
}

export default function SystemSettings() {
  const [settings, setSettings] = useState<SystemSettings>(() => loadSystemSettings());
  const [savedSettings, setSavedSettings] = useState<SystemSettings>(() => loadSystemSettings());

  useEffect(() => {
    void refreshSystemSettings().then((next) => {
      setSettings(next);
      setSavedSettings(next);
    });
  }, []);

  const update = <Section extends keyof SystemSettings>(section: Section, values: Partial<SystemSettings[Section]>) => {
    setSettings((current) => ({
      ...current,
      [section]: { ...current[section], ...values },
    }));
  };

  const hasChanges = JSON.stringify(settings) !== JSON.stringify(savedSettings);

  const save = () => {
    void saveSystemSettings(settings).then((next) => {
      setSavedSettings(next);
      setSettings(next);
      toast.success('System settings saved');
    });
  };

  const restoreDefaults = () => {
    void resetSystemSettings().then((next) => {
      setSavedSettings(next);
      setSettings(next);
      toast.success('Default settings restored');
    });
  };

  const toggleFrequency = (frequency: typeof REPORTING_FREQUENCIES[number]) => {
    const next = settings.effectiveness.enabledFrequencies.includes(frequency)
      ? settings.effectiveness.enabledFrequencies.filter((item) => item !== frequency)
      : [...settings.effectiveness.enabledFrequencies, frequency];
    update('effectiveness', {
      enabledFrequencies: REPORTING_FREQUENCIES.filter((item) => next.includes(item)),
    });
  };

  return (
    <div className="min-h-screen bg-slate-50 p-4 md:p-8">
      <div className="mx-auto max-w-5xl space-y-6">
        <header className="flex flex-col gap-4 border-b border-slate-200 pb-6 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-3">
            <div className="rounded-lg bg-slate-900 p-3">
              <Settings className="h-6 w-6 text-white" />
            </div>
            <div>
              <h1 className="text-3xl font-bold text-slate-950">System Settings</h1>
              <p className="text-slate-600">Administrative preferences for the live system.</p>
            </div>
          </div>
          <div className="flex gap-2">
            <Button variant="outline" disabled={!hasChanges} onClick={() => setSettings(savedSettings)}>
              Cancel
            </Button>
            <Button
              className="system-settings-save gap-2 disabled:pointer-events-auto disabled:cursor-not-allowed disabled:border-cyan-700 disabled:bg-cyan-950 disabled:text-slate-100 disabled:opacity-100 disabled:hover:bg-cyan-950 disabled:hover:text-slate-100 [&_svg]:text-current"
              disabled={!hasChanges}
              title={!hasChanges ? 'No unsaved changes' : undefined}
              onClick={save}
            >
              <Save className="h-4 w-4" />
              Save Changes
            </Button>
          </div>
        </header>

        <Card>
          <CardHeader>
            <CardTitle>System Information</CardTitle>
            <CardDescription>Identity and contact details shown by the system.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 md:grid-cols-2">
            <div className="space-y-2">
              <Label>System name</Label>
              <Input value={settings.systemInformation.name} onChange={(e) => update('systemInformation', { name: e.target.value })} />
            </div>
            <div className="space-y-2">
              <Label>Organization / office</Label>
              <Input value={settings.systemInformation.organization} onChange={(e) => update('systemInformation', { organization: e.target.value })} />
            </div>
            <div className="space-y-2 md:col-span-2">
              <Label>Description</Label>
              <Textarea value={settings.systemInformation.description} onChange={(e) => update('systemInformation', { description: e.target.value })} />
            </div>
            <div className="space-y-2">
              <Label>Contact email</Label>
              <Input type="email" value={settings.systemInformation.contactEmail} onChange={(e) => update('systemInformation', { contactEmail: e.target.value })} />
            </div>
            <div className="space-y-2">
              <Label>Contact phone</Label>
              <Input value={settings.systemInformation.contactPhone} onChange={(e) => update('systemInformation', { contactPhone: e.target.value })} />
            </div>
            <div className="space-y-2">
              <Label>System version</Label>
              <Input value={settings.systemInformation.version} readOnly />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Map Configuration</CardTitle>
            <CardDescription>Defaults used when the public and admin map views open.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 md:grid-cols-2">
            <div className="space-y-2">
              <Label>Default basemap</Label>
              <Select value={settings.map.defaultBasemap} onValueChange={(value: 'street' | 'satellite') => update('map', { defaultBasemap: value })}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="street">Street map</SelectItem>
                  <SelectItem value="satellite">Satellite imagery</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>Coordinate display</Label>
              <Select value={settings.map.coordinateSystem} onValueChange={(value: SystemSettings['map']['coordinateSystem']) => update('map', { coordinateSystem: value })}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="WGS84">WGS84</SelectItem>
                  <SelectItem value="PRS92">PRS92</SelectItem>
                  <SelectItem value="UTM51N">UTM 51N</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>Default latitude</Label>
              <Input type="number" step="0.0001" value={settings.map.defaultCenter.lat} onChange={(e) => update('map', { defaultCenter: { ...settings.map.defaultCenter, lat: Number(e.target.value) } })} />
            </div>
            <div className="space-y-2">
              <Label>Default longitude</Label>
              <Input type="number" step="0.0001" value={settings.map.defaultCenter.lng} onChange={(e) => update('map', { defaultCenter: { ...settings.map.defaultCenter, lng: Number(e.target.value) } })} />
            </div>
            <div className="space-y-2">
              <Label>Default zoom</Label>
              <Input type="number" min="3" max="18" value={settings.map.defaultZoom} onChange={(e) => update('map', { defaultZoom: Math.min(18, Math.max(3, Number(e.target.value))) })} />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Public Map</CardTitle>
            <CardDescription>Guest-visible display toggles that are safe to expose publicly.</CardDescription>
          </CardHeader>
          <CardContent>
            <ToggleRow label="Show ecosystem coverage" description="Include habitat coverage in public MPA views." checked={settings.publicMap.showEcosystemLayer} onChange={(value) => update('publicMap', { showEcosystemLayer: value })} />
            <ToggleRow label="Show public MPA information" description="Allow guests to open public MPA details." checked={settings.publicMap.showMpaInformation} onChange={(value) => update('publicMap', { showMpaInformation: value })} />
            <ToggleRow label="Show ordinance information" description="Include ordinance and legal-basis details in public popups." checked={settings.publicMap.showOrdinanceInformation} onChange={(value) => update('publicMap', { showOrdinanceInformation: value })} />
            <ToggleRow label="Show conservation overview" description="Show the public overview panel." checked={settings.publicMap.showConservationOverview} onChange={(value) => update('publicMap', { showConservationOverview: value })} />
            <div className="mt-4 max-w-sm space-y-2">
              <Label>Public default basemap</Label>
              <Select value={settings.publicMap.defaultBasemap} onValueChange={(value: 'street' | 'satellite') => update('publicMap', { defaultBasemap: value })}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="street">Street map</SelectItem>
                  <SelectItem value="satellite">Satellite imagery</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Management Effectiveness</CardTitle>
            <CardDescription>Available assessment reporting frequencies and public-facing assessment flags.</CardDescription>
          </CardHeader>
          <CardContent>
            <p className="mb-3 text-sm font-medium text-slate-700">Available reporting frequencies</p>
            <div className="grid gap-2 sm:grid-cols-2">
              {REPORTING_FREQUENCIES.map((frequency) => (
                <ToggleRow
                  key={frequency}
                  label={frequency}
                  description="Available in assessment forms and filters."
                  checked={settings.effectiveness.enabledFrequencies.includes(frequency)}
                  onChange={() => toggleFrequency(frequency)}
                />
              ))}
            </div>
            <div className="mt-4 space-y-3">
              <ToggleRow
                label="Display assessment dates"
                description="Show date metadata in public effectiveness views."
                checked={Boolean(settings.effectiveness.showAssessmentDates)}
                onChange={(value) => update('effectiveness', { showAssessmentDates: value })}
              />
              <ToggleRow
                label="Notify on returned assessment"
                description="Send notifications when an assessment is returned to the submitter."
                checked={Boolean(settings.effectiveness.notifyOnReturnedAssessment)}
                onChange={(value) => update('effectiveness', { notifyOnReturnedAssessment: value })}
              />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>System Maintenance</CardTitle>
            <CardDescription>Reset the current configuration to the approved backend defaults.</CardDescription>
          </CardHeader>
          <CardContent>
            <Button variant="outline" onClick={restoreDefaults}>
              Restore default settings
            </Button>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

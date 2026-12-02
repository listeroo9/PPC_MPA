import { useEffect, useState, type ReactNode } from 'react';
import { Save } from 'lucide-react';
import { toast } from 'sonner';
import { Field } from '../components/ds/Field';
import { InlineAlert } from '../components/ds/InlineAlert';
import { PageHeader } from '../components/ds/PageHeader';
import { Reveal } from '../components/ds/Reveal';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../components/ui/select';
import { Switch } from '../components/ui/switch';
import { Textarea } from '../components/ui/textarea';
import { DEFAULT_SYSTEM_SETTINGS, REPORTING_FREQUENCIES, loadSystemSettings, refreshSystemSettings, resetSystemSettings, saveSystemSettings } from '../lib/systemSettings';
import type { SystemSettings } from '../lib/systemSettings';

function ToggleRow({ label, description, checked, onChange }: { label: string; description: string; checked: boolean; onChange: (value: boolean) => void }) {
  return (
    <div className="flex items-center justify-between gap-4 border-b border-line py-3 last:border-0">
      <div>
        <p className="font-medium text-fg">{label}</p>
        <p className="text-sm text-fg-muted">{description}</p>
      </div>
      <Switch checked={checked} onCheckedChange={onChange} aria-label={label} />
    </div>
  );
}

/** A settings group: what it is on the left, its controls on the right, separated by a divider (no card per group). */
function SettingsGroup({ id, title, description, children }: { id: string; title: string; description: string; children: ReactNode }) {
  return (
    <Reveal as="section" aria-labelledby={`${id}-heading`} className="grid gap-4 border-t border-line pt-6 lg:grid-cols-[15rem_minmax(0,1fr)] lg:gap-10">
      <div className="space-y-1">
        <h2 id={`${id}-heading`} className="text-base font-semibold text-fg">{title}</h2>
        <p className="text-sm text-fg-muted">{description}</p>
      </div>
      <div>{children}</div>
    </Reveal>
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
  // One request at a time: Save and Restore defaults never overlap or repeat while one is running. A failure keeps the form exactly as it was
  // (unsaved edits stay unsaved and are still shown as such) and says so next to the control that was used; no server detail is shown.
  const [pending, setPending] = useState<'save' | 'restore' | null>(null);
  const [failure, setFailure] = useState<{ action: 'save' | 'restore'; message: string } | null>(null);
  const busy = pending !== null;

  const save = () => {
    if (busy || !hasChanges) return;
    setPending('save');
    setFailure(null);
    void saveSystemSettings(settings)
      .then((next) => {
        setSavedSettings(next);
        setSettings(next);
        toast.success('System settings saved');
      })
      .catch(() => setFailure({ action: 'save', message: 'System settings could not be saved. Your changes have not been saved and are still shown above; try again.' }))
      .finally(() => setPending(null));
  };

  const restoreDefaults = () => {
    if (busy) return;
    setPending('restore');
    setFailure(null);
    void resetSystemSettings()
      .then((next) => {
        setSavedSettings(next);
        setSettings(next);
        toast.success('Default settings restored');
      })
      .catch(() => setFailure({ action: 'restore', message: 'Default settings could not be restored. Nothing was changed; try again.' }))
      .finally(() => setPending(null));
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
    <div className="mx-auto max-w-5xl space-y-8">
      <PageHeader
        size="page"
        title="System Settings"
        description="Administrative preferences for the live system."
      />

      {/* While a save or a restore is running every setting is locked (a native disabled fieldset disables every control in it), so nothing
          typed meanwhile can be overwritten by the response; the controls come back when the request ends, whatever its outcome. */}
      <fieldset disabled={busy} aria-busy={busy || undefined} className="min-w-0 space-y-8">
      <SettingsGroup id="system-information" title="System Information" description="Identity and contact details shown by the system.">
        <div className="grid gap-4 md:grid-cols-2">
          <Field id="setting-system-name" label="System name">
            <Input id="setting-system-name" value={settings.systemInformation.name} onChange={(e) => update('systemInformation', { name: e.target.value })} />
          </Field>
          <Field id="setting-organization" label="Organization / office">
            <Input id="setting-organization" value={settings.systemInformation.organization} onChange={(e) => update('systemInformation', { organization: e.target.value })} />
          </Field>
          <Field id="setting-description" label="Description" className="md:col-span-2">
            <Textarea id="setting-description" value={settings.systemInformation.description} onChange={(e) => update('systemInformation', { description: e.target.value })} />
          </Field>
          <Field id="setting-contact-email" label="Contact email">
            <Input id="setting-contact-email" type="email" value={settings.systemInformation.contactEmail} onChange={(e) => update('systemInformation', { contactEmail: e.target.value })} />
          </Field>
          <Field id="setting-contact-phone" label="Contact phone">
            <Input id="setting-contact-phone" value={settings.systemInformation.contactPhone} onChange={(e) => update('systemInformation', { contactPhone: e.target.value })} />
          </Field>
          <Field id="setting-version" label="System version" hint="Read-only.">
            <Input id="setting-version" value={settings.systemInformation.version} readOnly aria-readonly="true" aria-describedby="setting-version-hint" className="cursor-default bg-surface-raised text-fg-secondary" />
          </Field>
        </div>
      </SettingsGroup>

      <SettingsGroup id="map-configuration" title="Map Configuration" description="Defaults used when the public and admin map views open.">
        <div className="grid gap-4 md:grid-cols-2">
          <Field id="setting-basemap" label="Default basemap">
            <Select value={settings.map.defaultBasemap} onValueChange={(value: 'street' | 'satellite') => update('map', { defaultBasemap: value })}>
              <SelectTrigger id="setting-basemap">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="street">Street map</SelectItem>
                <SelectItem value="satellite">Satellite imagery</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          <Field id="setting-coordinates" label="Coordinate display">
            <Select value={settings.map.coordinateSystem} onValueChange={(value: SystemSettings['map']['coordinateSystem']) => update('map', { coordinateSystem: value })}>
              <SelectTrigger id="setting-coordinates">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="WGS84">WGS84</SelectItem>
                <SelectItem value="PRS92">PRS92</SelectItem>
                <SelectItem value="UTM51N">UTM 51N</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          <Field id="setting-latitude" label="Default latitude">
            <Input id="setting-latitude" type="number" step="0.0001" value={settings.map.defaultCenter.lat} onChange={(e) => update('map', { defaultCenter: { ...settings.map.defaultCenter, lat: Number(e.target.value) } })} />
          </Field>
          <Field id="setting-longitude" label="Default longitude">
            <Input id="setting-longitude" type="number" step="0.0001" value={settings.map.defaultCenter.lng} onChange={(e) => update('map', { defaultCenter: { ...settings.map.defaultCenter, lng: Number(e.target.value) } })} />
          </Field>
          <Field id="setting-zoom" label="Default zoom">
            <Input id="setting-zoom" type="number" min="3" max="18" value={settings.map.defaultZoom} onChange={(e) => update('map', { defaultZoom: Math.min(18, Math.max(3, Number(e.target.value))) })} />
          </Field>
        </div>
      </SettingsGroup>

      <SettingsGroup id="public-map" title="Public Map" description="Guest-visible display toggles that are safe to expose publicly.">
        <ToggleRow label="Show ecosystem coverage" description="Include habitat coverage in public MPA views." checked={settings.publicMap.showEcosystemLayer} onChange={(value) => update('publicMap', { showEcosystemLayer: value })} />
        <ToggleRow label="Show public MPA information" description="Allow guests to open public MPA details." checked={settings.publicMap.showMpaInformation} onChange={(value) => update('publicMap', { showMpaInformation: value })} />
        <ToggleRow label="Show ordinance information" description="Include ordinance and legal-basis details in public popups." checked={settings.publicMap.showOrdinanceInformation} onChange={(value) => update('publicMap', { showOrdinanceInformation: value })} />
        <ToggleRow label="Show conservation overview" description="Show the public overview panel." checked={settings.publicMap.showConservationOverview} onChange={(value) => update('publicMap', { showConservationOverview: value })} />
        <div className="mt-4 max-w-sm">
          <Field id="setting-public-basemap" label="Public default basemap">
            <Select value={settings.publicMap.defaultBasemap} onValueChange={(value: 'street' | 'satellite') => update('publicMap', { defaultBasemap: value })}>
              <SelectTrigger id="setting-public-basemap">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="street">Street map</SelectItem>
                <SelectItem value="satellite">Satellite imagery</SelectItem>
              </SelectContent>
            </Select>
          </Field>
        </div>
      </SettingsGroup>

      <SettingsGroup id="research-catalog" title="Research data catalog" description="What researchers can pick from when they request data. Records that are not listed can still be described and matched by an administrator.">
        <ToggleRow
          label="Enable the researcher record catalog"
          description="When off, researchers can only describe the records they need or ask for all eligible records."
          checked={settings.researchCatalog?.enabled ?? true}
          onChange={(value) => update('researchCatalog', { enabled: value })}
        />
        <ToggleRow
          label="List MPAs in the catalog"
          description="Lists only MPAs already shown on the public map (name, type, barangay). Also requires public MPA information to be shown."
          checked={settings.researchCatalog?.listMpas ?? true}
          onChange={(value) => update('researchCatalog', { listMpas: value })}
        />
        <ToggleRow
          label="List ordinances in the catalog"
          description="Publishes each listed ordinance's number and title to anyone using the research request form. Also requires public ordinance information to be shown."
          checked={settings.researchCatalog?.listOrdinances ?? false}
          onChange={(value) => update('researchCatalog', { listOrdinances: value })}
        />
        {settings.researchCatalog?.listOrdinances && (
          <p role="note" className="mt-3 rounded-md border border-warning-line bg-warning-bg p-3 text-sm text-fg" data-ordinance-disclosure-warning>
            Ordinance discovery is on: ordinance numbers and titles linked to public MPAs become visible to the public on the researcher request form. Contents, rules and documents are never listed.
            {!settings.publicMap.showOrdinanceInformation && " It has no effect while public ordinance information is hidden."}
          </p>
        )}
      </SettingsGroup>

      <SettingsGroup id="management-effectiveness" title="Management Effectiveness" description="Available assessment reporting frequencies and public-facing assessment flags.">
        <p className="mb-3 text-sm font-medium text-fg-secondary">Available reporting frequencies</p>
        <div className="grid gap-x-6 sm:grid-cols-2">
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
        <div className="mt-4">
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
      </SettingsGroup>
      </fieldset>

      <SettingsGroup id="system-maintenance" title="System Maintenance" description="Reset the current configuration to the approved backend defaults.">
        <Button variant="secondary" onClick={restoreDefaults} loading={pending === 'restore'} disabled={busy}>
          Restore default settings
        </Button>
        {failure?.action === 'restore' && <InlineAlert tone="danger" role="alert" motion="enter" className="mt-3"><p>{failure.message}</p></InlineAlert>}
      </SettingsGroup>

      {/* The form's actions at the end of the form, where the last change was made (normal flow: never floating over the fields). */}
      <section aria-label="Save settings" className="space-y-3 border-t border-line pt-6">
        {failure?.action === 'save' && <InlineAlert tone="danger" role="alert" motion="enter"><p>{failure.message}</p></InlineAlert>}
        <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-2">
          <p role="status" className="mr-auto text-sm text-fg-muted sm:mr-0">{pending === 'save' ? 'Saving changes…' : hasChanges ? 'Unsaved changes' : 'All changes saved'}</p>
          <Button variant="secondary" disabled={!hasChanges || busy} onClick={() => setSettings(savedSettings)}>
            Cancel
          </Button>
          <Button
            className="system-settings-save gap-2 disabled:pointer-events-auto disabled:cursor-not-allowed disabled:border-brand disabled:bg-selected disabled:text-fg disabled:opacity-100 disabled:hover:bg-selected disabled:hover:text-fg [&_svg]:text-current"
            disabled={!hasChanges || busy}
            loading={pending === 'save'}
            title={!hasChanges ? 'No unsaved changes' : undefined}
            onClick={save}
          >
            <Save className="h-4 w-4" aria-hidden="true" />
            Save Changes
          </Button>
        </div>
      </section>
    </div>
  );
}

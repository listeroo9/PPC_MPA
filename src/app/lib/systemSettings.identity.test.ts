import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const settingsSource = readFileSync(new URL("./systemSettings.ts", import.meta.url), "utf8");
const shellSource = readFileSync(new URL("../layouts/RootLayout.tsx", import.meta.url), "utf8");
const publicMapSource = readFileSync(new URL("../pages/PublicMapViewer.tsx", import.meta.url), "utf8");
const loginSource = readFileSync(new URL("../pages/Login.tsx", import.meta.url), "utf8");
const landingSource = readFileSync(new URL("../pages/Landing.tsx", import.meta.url), "utf8");
const reportsSource = readFileSync(new URL("../pages/Reports.tsx", import.meta.url), "utf8");

test("settings expose a static safe fallback and notify mounted consumers after refresh/save", () => {
  assert.match(settingsSource, /name: 'Puerto Princesa MPA Management System'/);
  assert.match(settingsSource, /organization: 'Puerto Princesa City Environment and Natural Resources Office'/);
  assert.match(settingsSource, /function updateCachedSettings[\s\S]*?settingsListeners\.forEach/);
  assert.match(settingsSource, /subscribeToSystemSettings/);
  assert.match(settingsSource, /publicSettingsRequest = api\.get<Partial<SystemSettings>>\('\/system-settings\/public\/'\)/);
  assert.match(settingsSource, /api\.patch<SystemSettings>\('\/system-settings\/'/);
  assert.match(settingsSource, /const \{ version, \.\.\.systemInformation \} = settings\.systemInformation/);
  assert.match(settingsSource, /settings: DEFAULT_SYSTEM_SETTINGS/);
  assert.match(settingsSource, /setSettings\(publicOnly \? DEFAULT_SYSTEM_SETTINGS : cachedSettings\)/);
});

test("authenticated shell uses the configured system name and organization", () => {
  assert.match(shellSource, /useSystemSettings\(true\)/);
  assert.match(shellSource, /\{systemSettings\.systemInformation\.name\}/);
  assert.match(shellSource, /\{systemSettings\.systemInformation\.organization\}/);
  assert.doesNotMatch(shellSource, /Puerto Princesa MPA System|Dynamic Management & Spatial Information Platform/);
});

test("public map uses configured identity with a constrained compact title", () => {
  assert.match(publicMapSource, /systemName=\{settings\.systemInformation\.name\}/);
  // the shared public header truncates the configured name so a long title never widens the page
  assert.match(readFileSync(new URL("../components/public/PublicHeader.tsx", import.meta.url), "utf8"), /min-w-0 truncate[^>]*>\{systemName\}/);
  assert.match(publicMapSource, /const \{ organization, contactEmail, contactPhone \} = settings\.systemInformation/);
  assert.match(publicMapSource, /getPublicContactLinks\(phone, email\)/);
  assert.doesNotMatch(publicMapSource, /Puerto Princesa MPA<\/h1>/);
});

test("login, landing, and generated reports use configured identity", () => {
  assert.match(loginSource, /usePublicSystemSettings/);
  assert.match(loginSource, /\{settings\.systemInformation\.name\}/);
  assert.match(landingSource, /usePublicSystemSettings/);
  assert.match(landingSource, /settings\.systemInformation\.description/);
  assert.match(reportsSource, /systemSettings\.systemInformation\.name/);
  assert.doesNotMatch(reportsSource, /Puerto Princesa MPA System/);
});

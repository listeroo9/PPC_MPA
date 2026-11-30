import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { listActivityIcons, createActivityIcon, deleteActivityIcon, getActivityIconUsage, setActivityIconActive, updateActivityIcon } from "../api/activityIcons.ts";
import { customIconId, iconKeyFallbackLabel } from "./activityIconKeys.ts";
import { reviewMpaCreate, reviewOrdinanceCorrection, reviewOrdinanceCreate } from "./approvalReview.ts";
import { fitWithin, readImageHeader } from "./iconImageHeader.ts";
import { reviewLegalLayer } from "./ordinanceLegalLifecycle.ts";

const ID = "11111111-2222-4333-8444-555555555555";
const KEY = `custom:${ID}`;

test("icon keys: only a well-formed custom key is custom, and a label never contains a key", () => {
  assert.equal(customIconId(KEY), ID);
  assert.equal(customIconId(` ${KEY} `), ID);
  for (const key of [null, undefined, "", "custom:", "custom:abc", KEY.toUpperCase(), `x${KEY}`, `${KEY}x`, "no_fishing.png", `${KEY}/../x`]) assert.equal(customIconId(key), null, String(key));
  assert.equal(iconKeyFallbackLabel(KEY), "Custom icon");
  assert.equal(iconKeyFallbackLabel("no_fishing.png"), "No Fishing");
  assert.equal(iconKeyFallbackLabel("bundled:no_net_fishing.png"), "No Net Fishing");
  assert.equal(iconKeyFallbackLabel("some/legacy value.svg"), "Unrecognized icon");
  assert.equal(iconKeyFallbackLabel(null), "No icon");
});

test("every bundled icon keeps its key and name", () => {
  for (const file of readdirSync("src/assets/threats")) assert.match(iconKeyFallbackLabel(file), /^[A-Z][A-Za-z ]+$/, file);
});

const png = (width: number, height: number, ...chunks: string[]) => {
  const bytes = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  const u32 = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  const chunk = (kind: string, data: number[]) => bytes.push(...u32(data.length), ...[...kind].map((c) => c.charCodeAt(0)), ...data, 0, 0, 0, 0);
  chunk("IHDR", [...u32(width), ...u32(height), 8, 6, 0, 0, 0]);
  chunks.forEach((kind) => chunk(kind, [1, 2, 3, 4, 5, 6, 7, 8]));
  return new Uint8Array(bytes);
};

test("image headers are read from the bytes, whatever the file claims", () => {
  assert.deepEqual(readImageHeader(png(640, 480, "tEXt", "IDAT")), { type: "image/png", width: 640, height: 480, animated: false });
  assert.equal(readImageHeader(png(8, 8, "acTL", "IDAT"))?.animated, true);
  assert.equal(readImageHeader(png(8, 8, "IDAT", "acTL"))?.animated, false, "acTL after the image data is not an animation");
  assert.equal(readImageHeader(png(60_000, 60_000, "IDAT"))?.width, 60_000, "a huge size is known without decoding");
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2, 0xff, 0xff, 0xc2, 0, 11, 8, 1, 44, 2, 88, 1, 1, 0x11, 0, 0]);
  assert.deepEqual(readImageHeader(jpeg), { type: "image/jpeg", width: 600, height: 300, animated: false });
  const riff = (kind: string, rest: number[]) => new Uint8Array([..."RIFF"].map((c) => c.charCodeAt(0)).concat([0, 0, 0, 0], [..."WEBP"].map((c) => c.charCodeAt(0)), [...kind].map((c) => c.charCodeAt(0)), [0, 0, 0, 0], rest, Array(20).fill(0)));
  assert.deepEqual(readImageHeader(riff("VP8X", [0x02, 0, 0, 0, 99, 0, 0, 49, 0, 0])), { type: "image/webp", width: 100, height: 50, animated: true });
  assert.deepEqual(readImageHeader(riff("VP8 ", [0, 0, 0, 0x9d, 1, 0x2a, 200, 0, 100, 0])), { type: "image/webp", width: 200, height: 100, animated: false });
  assert.deepEqual(readImageHeader(riff("VP8L", [0x2f, 0x1f, 0xc0, 0x07, 0])), { type: "image/webp", width: 32, height: 32, animated: false });
  for (const bytes of [new Uint8Array(0), new Uint8Array(50), new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>"), new TextEncoder().encode("GIF89a____________________")]) assert.equal(readImageHeader(bytes), null);
  for (const length of [12, 20, 30]) { readImageHeader(png(8, 8).subarray(0, length)); readImageHeader(jpeg.subarray(0, length)); }
});

test("images are fitted, never enlarged, stretched or cropped", () => {
  assert.deepEqual(fitWithin(1024, 512, 256), { width: 256, height: 128 });
  assert.deepEqual(fitWithin(300, 900, 256), { width: 85, height: 256 });
  assert.deepEqual(fitWithin(40, 20, 256), { width: 40, height: 20 });
  assert.deepEqual(fitWithin(4096, 1, 256), { width: 256, height: 1 });
});

test("API: paths, bodies and validated answers", async () => {
  const calls: string[] = [];
  let answer: unknown;
  globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
    calls.push(`${init?.method} ${new URL(String(url)).pathname.replace("/api/v1", "")} ${init?.body ?? ""}`.trim());
    return new Response(answer === undefined ? null : JSON.stringify(answer), { status: answer === undefined ? 204 : 200 });
  }) as typeof fetch;
  const dto = { id: ID, icon_key: KEY, name: "Snorkeling", category: "allowed", is_active: true, width: 8, height: 8 };
  const icon = { id: ID, iconKey: KEY, name: "Snorkeling", category: "allowed", isActive: true };
  answer = { results: [dto] };
  assert.deepEqual(await listActivityIcons(), [icon]);
  answer = dto;
  assert.deepEqual(await createActivityIcon({ name: "Snorkeling", category: "allowed", imageBase64: "AAAA" }), icon);
  await updateActivityIcon(ID, { name: "X" });
  await setActivityIconActive(ID, false);
  await setActivityIconActive(ID, true);
  answer = { ...dto, usage: { rules: 2, pending_proposals: 1 } };
  assert.deepEqual(await getActivityIconUsage(ID), { rules: 2, pendingProposals: 1 });
  answer = undefined;
  await deleteActivityIcon(ID);
  assert.deepEqual(calls, [
    "GET /activity-icons/", `POST /activity-icons/ {"name":"Snorkeling","category":"allowed","image_base64":"AAAA"}`, `PATCH /activity-icons/${ID}/ {"name":"X"}`,
    `POST /activity-icons/${ID}/archive/ {}`, `POST /activity-icons/${ID}/restore/ {}`, `GET /activity-icons/${ID}/`, `DELETE /activity-icons/${ID}/`,
  ]);
  for (const bad of [{ results: [{ ...dto, icon_key: "custom:other" }] }, { results: [{ ...dto, category: "other" }] }, { results: {} }, [], { results: [{ ...dto, is_active: 1 }] }]) {
    answer = bad;
    await assert.rejects(listActivityIcons(), /invalid icon response/);
  }
});

test("approval reviews carry the icon separately and never put a key in readable text", () => {
  const rule = { rule_id: "r1", rule_type: "permitted", rule_label: "Snorkeling", description: "Text.", scope_type: "entire_mpa", icon_key: KEY };
  const correction = reviewOrdinanceCorrection({ ordinance: {}, rules: [{ ...rule, icon_key: "no_fishing.png" }] }, { rules: [{ rule_id: "r1", icon_key: KEY }] });
  assert.deepEqual(correction.rules[0].changes[0], { field: "icon_key", label: "Icon", current: "No Fishing", proposed: "Custom icon", changed: true, icon: { current: "no_fishing.png", proposed: KEY } });
  const removed = reviewOrdinanceCorrection({ ordinance: {}, rules: [rule] }, { rules: [{ rule_id: "r1", icon_key: null }] });
  assert.equal(removed.rules[0].changes[0].proposed, "No icon");
  assert.equal(reviewOrdinanceCreate({ metadata: {}, rules: [rule] }).rules[0].iconKey, KEY);
  const mpa = reviewMpaCreate({ mpa: {}, ordinance: {}, rules: [rule, { ...rule, icon_key: null }] });
  assert.deepEqual([mpa.rules.length, mpa.ruleIcons], [2, [KEY, null]]);
  assert.equal(reviewLegalLayer("amend", {}, { metadata: {}, rules: [rule] }).rules[0].iconKey, KEY);
});

test("the library lives on the server: no icon code uses browser storage", () => {
  for (const file of ["hooks/useActivityIcons.ts", "api/activityIcons.ts", "lib/ordinanceIconLibrary.ts", "lib/iconImage.ts", "components/OrdinanceIconLibraryManager.tsx", "components/OrdinanceIconSelector.tsx"]) {
    assert.doesNotMatch(readFileSync(`src/app/${file}`, "utf8"), /localStorage|sessionStorage|indexedDB|caches\./, file);
  }
});

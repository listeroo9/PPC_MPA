import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { NAV_GROUPS, navIndex, visibleNavGroups } from "../layouts/navigation.ts";
import { resolvePageDirection } from "./pageDirection.ts";

const go = (from: string | null, to: string, extra: Partial<Parameters<typeof resolvePageDirection>[0]> = {}) => resolvePageDirection({ from, to, ...extra });

test("sidebar index: one flat order over the full group list, shared by both roles, nested routes resolve to their parent", () => {
  const all = NAV_GROUPS.flatMap((group) => group.items.map((item) => item.path));
  assert.equal(navIndex("/dashboard"), 0);
  assert.equal(navIndex("/dashboard/notifications"), 1);
  assert.equal(navIndex("/dashboard/map/edit"), navIndex("/dashboard/map"), "Map Editor is View Map in the sidebar");
  assert.equal(navIndex("/dashboard/research-data-requests/abc"), navIndex("/dashboard/research-data-requests"));
  assert.equal(navIndex("/dashboard/profile"), null, "pages without a sidebar item have no index");
  assert.equal(navIndex("/login"), null);
  // the staff order is a subsequence of the full order, so relative order is identical for both roles
  for (const role of ["admin", "staff"] as const) {
    const indices = visibleNavGroups(role).flatMap((group) => group.items.map((item) => all.indexOf(item.path)));
    assert.deepEqual(indices, [...indices].sort((a, b) => a - b), `${role} sees the sidebar in the full order`);
  }
});

test("sidebar moves: lower destination = sidebar-down, higher destination = sidebar-up, same page = none", () => {
  assert.equal(go("/dashboard", "/dashboard/ordinances"), "sidebar-down");
  assert.equal(go("/dashboard/reports", "/dashboard/notifications"), "sidebar-up");
  assert.equal(go("/dashboard/notifications", "/dashboard/map"), "sidebar-down");
  assert.equal(go("/dashboard/ecosystem", "/dashboard/ecosystem"), "none");
  assert.equal(go("/dashboard/ecosystem", "/dashboard/ecosystem/"), "none", "a trailing slash is the same page");
  // direction follows the real position, not the group name: Overview -> Research Access is down, and back up is up
  assert.equal(go("/dashboard", "/dashboard/research-api-access"), "sidebar-down");
  assert.equal(go("/dashboard/research-api-access", "/dashboard"), "sidebar-up");
  // a nested route moves like its parent item
  assert.equal(go("/dashboard/notifications", "/dashboard/research-data-requests/abc"), "sidebar-down");
});

test("hierarchy: drill in is forward, return is back; a hierarchy pair that is also a sidebar pair obeys the source", () => {
  assert.equal(go("/dashboard/map", "/dashboard/map/edit"), "forward");
  assert.equal(go("/dashboard/map/edit", "/dashboard/map"), "back");
  // Field Incident Log is a child of Field Incident Management but is listed BEFORE it for staff: in-page Back/Cancel is horizontal,
  // a sidebar click is vertical
  assert.equal(go("/dashboard/field-incidents", "/dashboard/field-incident-log"), "forward");
  assert.equal(go("/dashboard/field-incident-log", "/dashboard/field-incidents"), "back");
  assert.equal(go("/dashboard/field-incident-log", "/dashboard/field-incidents", { source: "sidebar" }), "sidebar-down");
  assert.equal(go("/dashboard/field-incidents", "/dashboard/field-incident-log", { source: "sidebar" }), "sidebar-up");
});

test("public surface: depth decides forward/back, lateral and unknown relations are neutral", () => {
  assert.equal(go("/", "/login", { fromDepth: 0, toDepth: 1 }), "forward");
  assert.equal(go("/login", "/", { fromDepth: 1, toDepth: 0 }), "back");
  assert.equal(go("/researchers", "/researchers/request", { fromDepth: 1, toDepth: 2 }), "forward");
  assert.equal(go("/researchers/data", "/researchers", { fromDepth: 2, toDepth: 1 }), "back");
  assert.equal(go("/view-map", "/researchers", { fromDepth: 1, toDepth: 1 }), "neutral", "same depth is lateral: no guessed direction");
  assert.equal(go("/researchers/request", "/researchers/data", { fromDepth: 2, toDepth: 2 }), "neutral");
  assert.equal(go("/access-denied", "/login"), "neutral", "unknown depth is neutral");
  assert.equal(go("/view-map", "/dashboard/profile", { fromDepth: 1 }), "neutral", "crossing surfaces is neutral");
});

test("layers: the Researcher Portal root drops in over Landing and lifts away to reveal it; it never uses the book direction", () => {
  // metadata comes from route handles: the portal root declares that it layers over "/"
  assert.equal(go("/", "/researchers", { fromDepth: 0, toDepth: 1, toLayerOver: "/" }), "layer-down");
  assert.equal(go("/researchers", "/", { fromDepth: 1, toDepth: 0, fromLayerOver: "/" }), "layer-up");
  // the layer relationship wins over depth AND over browser history direction
  assert.equal(go("/researchers", "/", { action: "pop", delta: -1, fromDepth: 1, toDepth: 0, fromLayerOver: "/" }), "layer-up");
  assert.equal(go("/", "/researchers", { action: "pop", delta: 1, fromDepth: 0, toDepth: 1, toLayerOver: "/" }), "layer-down");
  // the rest of the Researcher section is the book model: only the portal ROOT is a layer
  assert.equal(go("/researchers", "/researchers/request", { fromDepth: 1, toDepth: 2, fromLayerOver: "/" }), "forward");
  assert.equal(go("/researchers/request", "/researchers", { fromDepth: 2, toDepth: 1, toLayerOver: "/" }), "back");
  assert.equal(go("/researchers/data", "/", { fromDepth: 2, toDepth: 0 }), "back", "a deeper Researcher page returning home is back, not a layer");
  // a hard load (no outgoing page) never plays the layer or the book direction
  assert.equal(go(null, "/researchers", { toLayerOver: "/" }), "initial");
});

test("no outgoing page: hard load, reload and replace are 'initial'; browser POP only uses its delta as a last resort", () => {
  assert.equal(go(null, "/dashboard"), "initial");
  assert.equal(go("/login", "/dashboard", { action: "replace" }), "initial");
  assert.equal(go("/dashboard", "/dashboard/ordinances", { action: "initial" }), "initial");
  // POP: relationships still win, the delta only breaks ties for unknown pairs
  assert.equal(go("/dashboard/ordinances", "/dashboard/notifications", { action: "pop", delta: -1 }), "sidebar-up");
  assert.equal(go("/access-denied", "/login", { action: "pop", delta: -1 }), "back");
  assert.equal(go("/access-denied", "/login", { action: "pop", delta: 1 }), "forward");
  assert.equal(go("/access-denied", "/login", { action: "pop", delta: null }), "neutral", "an unknown delta never guesses");
});

test("the layer relationship lives in route metadata only, not in components or CSS", () => {
  const routes = readFileSync(new URL("../routes.tsx", import.meta.url), "utf8");
  assert.match(routes, /path: "\/researchers", Component: ResearcherPortal, handle: \{ depth: 1, layer: "\/" \}/, "the portal root declares that it layers over Landing");
  for (const file of ["../components/ds/RouteTransition.tsx", "../layouts/PublicRouteLayout.tsx", "../layouts/RootLayout.tsx", "../../styles/motion.css"]) {
    assert.equal(/\/researchers/.test(readFileSync(new URL(file, import.meta.url), "utf8")), false, "no hard-coded Researcher path outside route metadata");
  }
});

test("the direction model is wired to the route table and the sidebar source, not scattered across pages", () => {
  const routes = readFileSync(new URL("../routes.tsx", import.meta.url), "utf8");
  for (const [path, depth] of [["/", 0], ["/login", 1], ["/view-map", 1], ["/researchers", 1], ["/researchers/request", 2], ["/researchers/data", 2], ["/researchers/request-status", 2], ["/researchers/api-guide", 2], ["/research/claim", 2]] as const) {
    const block = new RegExp(`path: "${path.replace(/\//g, "\\/")}",[\\s\\S]{0,260}?depth: ${depth}`);
    assert.match(routes, block, `${path} declares depth ${depth} in routes.tsx`);
  }
});

/** D3: every ordered pair of public routes, resolved with the depth/layer metadata READ FROM routes.tsx, against the approved grammar. */
test("D3 public matrix: Landing/Login/Map are a book, the Portal root is a layer over Landing, the Researcher section is a book, siblings are neutral", () => {
  const routes = readFileSync(new URL("../routes.tsx", import.meta.url), "utf8");
  const meta = (path: string) => {
    const block = new RegExp(String.raw`path: "${path.replace(/\//g, String.raw`\/`)}",[\s\S]{0,300}?handle: \{([^}]*)\}`).exec(routes)?.[1] ?? "";
    const depth = /depth: (\d+)/.exec(block)?.[1];
    const layer = /layer: "([^"]+)"/.exec(block)?.[1];
    return { depth: depth === undefined ? undefined : Number(depth), layer };
  };
  const pair = (from: string, to: string) => go(from, to, { fromDepth: meta(from).depth, toDepth: meta(to).depth, fromLayerOver: meta(from).layer, toLayerOver: meta(to).layer });
  const expected: Array<[string, string, string]> = [
    // Landing <-> Login, Landing <-> Public Map: a book (forward pulls Landing left, back is the mirror)
    ["/", "/login", "forward"], ["/login", "/", "back"],
    ["/", "/view-map", "forward"], ["/view-map", "/", "back"],
    // Landing <-> Researcher Portal root: a layer, never the book
    ["/", "/researchers", "layer-down"], ["/researchers", "/", "layer-up"],
    // inside the Researcher section: the book
    ["/researchers", "/researchers/request", "forward"], ["/researchers/request", "/researchers", "back"],
    ["/researchers", "/researchers/data", "forward"], ["/researchers/data", "/researchers", "back"],
    // siblings are lateral: no guessed direction
    ["/researchers/request", "/researchers/data", "neutral"], ["/researchers/data", "/researchers/request", "neutral"],
    ["/login", "/view-map", "neutral"], ["/view-map", "/login", "neutral"],
    ["/login", "/researchers", "neutral"], ["/view-map", "/researchers", "neutral"], ["/researchers", "/view-map", "neutral"],
    // a deeper Researcher page returning to Landing is a plain return, not the layer lift
    ["/researchers/request", "/", "back"], ["/researchers/data", "/", "back"],
    // the same page is not a transition
    ["/", "/", "none"], ["/researchers", "/researchers", "none"],
  ];
  for (const [from, to, direction] of expected) assert.equal(pair(from, to), direction, `${from} -> ${to}`);
  // only the portal root declares a layer; no other public route does
  assert.deepEqual(["/", "/login", "/view-map", "/researchers", "/researchers/request", "/researchers/data"].filter((path) => meta(path).layer !== undefined), ["/researchers"]);
  // a direct load (no outgoing page), a reload or a redirect never travels, whatever the route
  for (const path of ["/", "/login", "/view-map", "/researchers", "/researchers/request", "/researchers/data"]) {
    assert.equal(go(null, path, { toDepth: meta(path).depth, toLayerOver: meta(path).layer }), "initial", `${path}: direct load`);
    assert.equal(go("/login", path, { action: "replace", toDepth: meta(path).depth }), "initial", `${path}: replace`);
  }
});

/** D4: browser history. The history delta is only a fallback; every semantic relationship outranks it. */
test("D4 history delta is the fallback only: negative = back, positive = forward, none = neutral", () => {
  // pages whose relationship is otherwise unknown (no depth, not in the sidebar, no hierarchy)
  assert.equal(go("/access-denied", "/dashboard/profile", { action: "pop", delta: -1 }), "back");
  assert.equal(go("/access-denied", "/dashboard/profile", { action: "pop", delta: 1 }), "forward");
  assert.equal(go("/access-denied", "/dashboard/profile", { action: "pop", delta: -3 }), "back", "a multi-step Back is still Back");
  assert.equal(go("/access-denied", "/dashboard/profile", { action: "pop", delta: 0 }), "neutral");
  assert.equal(go("/access-denied", "/dashboard/profile", { action: "pop", delta: null }), "neutral", "no usable history index: never guess");
  assert.equal(go("/access-denied", "/dashboard/profile", { action: "pop" }), "neutral");
});

test("D4 precedence: same route, layers, sidebar, hierarchy and declared lateral all beat the history delta", () => {
  for (const delta of [-1, 1, -4]) {
    const pop = { action: "pop" as const, delta };
    // 1. same route
    assert.equal(go("/dashboard/notifications", "/dashboard/notifications", pop), "none");
    assert.equal(go("/researchers", "/researchers", { ...pop, fromDepth: 1, toDepth: 1 }), "none");
    // 2. layer metadata: Back/Forward across Landing <-> Portal is the layer, whatever the delta says
    assert.equal(go("/researchers", "/", { ...pop, fromDepth: 1, toDepth: 0, fromLayerOver: "/" }), "layer-up");
    assert.equal(go("/", "/researchers", { ...pop, fromDepth: 0, toDepth: 1, toLayerOver: "/" }), "layer-down");
    // 3. sidebar order (vertical grammar): the destination position decides, not the direction of travel through history
    assert.equal(go("/dashboard/effectiveness", "/dashboard/notifications", pop), "sidebar-up");
    assert.equal(go("/dashboard/notifications", "/dashboard/effectiveness", pop), "sidebar-down");
    // 3. hierarchy: View Map <-> Map Editor, Field Incident Management <-> Log
    assert.equal(go("/dashboard/map", "/dashboard/map/edit", pop), "forward");
    assert.equal(go("/dashboard/map/edit", "/dashboard/map", pop), "back");
    assert.equal(go("/dashboard/field-incidents", "/dashboard/field-incident-log", pop), "forward");
    assert.equal(go("/dashboard/field-incident-log", "/dashboard/field-incidents", pop), "back");
    // 3. public depth, and a declared lateral (equal depth) stays neutral through history
    assert.equal(go("/", "/login", { ...pop, fromDepth: 0, toDepth: 1 }), "forward");
    assert.equal(go("/login", "/", { ...pop, fromDepth: 1, toDepth: 0 }), "back");
    assert.equal(go("/researchers/request", "/researchers/data", { ...pop, fromDepth: 2, toDepth: 2 }), "neutral");
    assert.equal(go("/researchers/data", "/researchers/request", { ...pop, fromDepth: 2, toDepth: 2 }), "neutral");
  }
});

test("D4 only a real history move gets a history direction: direct loads and replace never do", () => {
  assert.equal(go(null, "/dashboard/notifications", { action: "pop", delta: -1 }), "initial", "no outgoing page");
  assert.equal(go(null, "/login", { action: "initial" }), "initial");
  assert.equal(go("/login", "/dashboard", { action: "replace", delta: -1 }), "initial", "a replace (login success, redirect, guard) never travels");
  assert.equal(go("/dashboard/profile", "/dashboard/notifications", { action: "replace", delta: 1 }), "initial");
});

test("D4 the pop handling lives in the page-transition controller only, reads the native history index, and stores nothing", () => {
  const controller = readFileSync(new URL("./pageTransition.ts", import.meta.url), "utf8");
  assert.match(controller, /history\.state as \{ idx\?: unknown \}/, "the history index is React Router's native history.state.idx");
  assert.match(controller, /function installPopHandling/);
  assert.equal(/localStorage|sessionStorage/.test(controller), false, "no stored history index");
  assert.match(controller, /resolvePageDirection\(\{ from: fromPath, to: pathname, action: "pop", delta/, "the same resolver decides, with the delta as an input");
  for (const file of ["../layouts/RootLayout.tsx", "../layouts/PublicRouteLayout.tsx", "../components/ds/RouteTransition.tsx"]) {
    assert.equal(/popstate|history\.state|historyIndex/.test(readFileSync(new URL(file, import.meta.url), "utf8")), false, `${file}: no history logic outside the controller`);
  }
});

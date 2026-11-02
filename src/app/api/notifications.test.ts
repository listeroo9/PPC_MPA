import assert from "node:assert/strict";
import test from "node:test";
import {
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
} from "./notifications.ts";

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function notificationDto(overrides: Record<string, unknown> = {}) {
  return {
    id: "notification-1",
    userId: "user-1",
    type: "field_incident_approved",
    title: "Field incident approved",
    message: "Your report was approved.",
    rejectionReason: null,
    read: false,
    createdAt: "2026-01-01T10:00:00Z",
    readAt: null,
    requestId: null,
    mpaId: "mpa-1",
    mpaName: "Reef",
    ordinanceId: null,
    ordinanceNumber: null,
    spatialComponentId: null,
    boundaryVersionId: null,
    entityId: "incident-1",
    ...overrides,
  };
}

test("notification list parses backend results and unread count", async (t) => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => response({
    count: 1,
    next: null,
    previous: null,
    results: [notificationDto()],
    unreadCount: 1,
  });
  t.after(() => { globalThis.fetch = originalFetch; });

  const result = await listNotifications();

  assert.equal(result.unreadCount, 1);
  assert.equal(result.notifications[0].entityId, "incident-1");
});

test("notification category and page are sent to the server while unread count stays global", async (t) => {
  const originalFetch = globalThis.fetch;
  const requested = { url: null as URL | null };
  globalThis.fetch = async (input) => {
    requested.url = new URL(String(input));
    return response({
      count: 72,
      next: "?page=3",
      previous: "?page=1",
      results: [],
      unreadCount: 19,
    });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const result = await listNotifications({ category: "unread", page: 2, pageSize: 25 });

  assert.equal(result.count, 72);
  assert.equal(result.unreadCount, 19);
  assert.equal(requested.url?.searchParams.get("category"), "unread");
  assert.equal(requested.url?.searchParams.get("page"), "2");
  assert.equal(requested.url?.searchParams.get("page_size"), "25");
});

test("read operations use authenticated notification endpoints", async (t) => {
  const originalFetch = globalThis.fetch;
  const requestedUrls: string[] = [];
  globalThis.fetch = async (input) => {
    const url = String(input);
    requestedUrls.push(url);
    if (url.endsWith("/read/")) {
      return response({ notification: notificationDto({ read: true }), unreadCount: 0 });
    }
    return response({ unreadCount: 0 });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  assert.equal(await markNotificationRead("notification-1"), 0);
  assert.equal(await markAllNotificationsRead(), 0);
  assert.ok(requestedUrls[0].endsWith("/notifications/notification-1/read/"));
  assert.ok(requestedUrls[1].endsWith("/notifications/read-all/"));
});

test("invalid notification response shapes are rejected", async (t) => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => response({
    count: 1,
    next: null,
    previous: null,
    results: [{ id: "broken" }],
    unreadCount: 0,
  });
  t.after(() => { globalThis.fetch = originalFetch; });

  await assert.rejects(listNotifications(), /invalid notification/i);
});

test("notification pagination rejects a negative result count", async (t) => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => response({
    count: -1,
    next: null,
    previous: null,
    results: [],
    unreadCount: 0,
  });
  t.after(() => { globalThis.fetch = originalFetch; });

  await assert.rejects(listNotifications(), /invalid notification list/i);
});

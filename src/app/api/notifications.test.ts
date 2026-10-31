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
    results: [notificationDto()],
    unreadCount: 1,
  });
  t.after(() => { globalThis.fetch = originalFetch; });

  const result = await listNotifications();

  assert.equal(result.unreadCount, 1);
  assert.equal(result.notifications[0].entityId, "incident-1");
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
    results: [{ id: "broken" }],
    unreadCount: 0,
  });
  t.after(() => { globalThis.fetch = originalFetch; });

  await assert.rejects(listNotifications(), /invalid notification/i);
});

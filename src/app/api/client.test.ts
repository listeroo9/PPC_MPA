import assert from "node:assert/strict";
import test from "node:test";
import { ApiClient } from "./client.ts";
import { ApiError } from "./errors.ts";

test("reports the HTTP status for a non-JSON server error response", async () => {
  const client = new ApiClient("http://api.test", async () => new Response(
    "<html><body>Internal Server Error</body></html>",
    { status: 500, headers: { "Content-Type": "text/html" } },
  ));

  await assert.rejects(
    client.get("/ordinances/1/rules/", { authenticated: false }),
    (error: unknown) => error instanceof ApiError
      && error.status === 500
      && error.message === "The server returned an error (HTTP 500). Please try again later.",
  );
});

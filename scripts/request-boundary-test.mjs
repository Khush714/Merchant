/**
 * Request-boundary invariants shared by every auth and CRUD endpoint: JSON body limits, origin
 * checks, input trimming, operating hours and the uniform ApiError -> response mapping.
 */
import assert from "node:assert/strict";
import {
  AUTH_REQUIRED_HEADER, BODY_LIMITS, ApiError, fail, readJson,
  sameOrigin, textValue, withinOperatingHours,
} from "../src/lib/server.ts";

function withEnv(values, run) {
  const previous = new Map(Object.entries(values).map(([key]) => [key, process.env[key]]));
  try {
    for (const [key, value] of Object.entries(values)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    return run();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

// --- Input trimming ---------------------------------------------------------------------------
assert.equal(textValue("  hello  "), "hello");
assert.equal(textValue("abcdef", 3), "abc");
assert.equal(textValue("x".repeat(250)).length, 200, "default cap is 200 characters");
for (const value of [null, undefined, 42, {}, ["a"], true]) {
  assert.equal(textValue(value), "", `non-string input must be discarded: ${String(value)}`);
}

// --- Operating hours (times are interpreted in Asia/Kolkata) ----------------------------------
const open = { hoursEnabled: true, opensAt: "09:00", closesAt: "18:00" };
const monday1030 = new Date("2026-06-01T10:30:00+05:30");
const monday1830 = new Date("2026-06-01T18:30:00+05:30");
assert.equal(withinOperatingHours({ ...open, hoursEnabled: false }, monday1830), true);
assert.equal(withinOperatingHours(open, monday1030), true);
assert.equal(withinOperatingHours(open, monday1830), false);
assert.equal(withinOperatingHours(open, new Date("2026-06-01T09:00:00+05:30")), true, "opening time is inclusive");
assert.equal(withinOperatingHours(open, new Date("2026-06-01T18:00:00+05:30")), false, "closing time is exclusive");
assert.equal(withinOperatingHours({ ...open, opensAt: "22:00", closesAt: "06:00" }, new Date("2026-06-01T23:00:00+05:30")), true);
assert.equal(withinOperatingHours({ ...open, opensAt: "22:00", closesAt: "06:00" }, new Date("2026-06-02T05:00:00+05:30")), true, "overnight windows cross midnight");

const weekly = (enabledDay) => Array.from({ length: 7 }, (_, day) => ({
  day, enabled: day === enabledDay, opensAt: "09:00", closesAt: "18:00",
}));
assert.equal(withinOperatingHours({ ...open, weeklyHours: weekly(1) }, monday1030), true);
assert.equal(withinOperatingHours({ ...open, weeklyHours: weekly(1) }, monday1830), false);
assert.equal(withinOperatingHours({ ...open, weeklyHours: weekly(2) }, monday1030), false, "a disabled weekday closes the outlet");
assert.equal(withinOperatingHours({ ...open, weeklyHours: weekly(-1) }, monday1030), true, "all-days-disabled means always open");
assert.equal(withinOperatingHours({ ...open, weeklyHours: weekly(-1).slice(0, 6) }, monday1030), true, "partial weekly config falls back to legacy hours");

// --- Origin checks ----------------------------------------------------------------------------
const request = (headers) => ({
  method: "GET",
  nextUrl: new URL("https://public.example.com/"),
  headers: new Headers(headers),
});
withEnv({ APP_ORIGIN: "" }, () => {
  assert.doesNotThrow(() => sameOrigin(request({})), "a same-origin browser request has no Origin header");
  assert.throws(() => sameOrigin(request({ "sec-fetch-site": "cross-site" })), (error) =>
    error instanceof ApiError && error.status === 403, "a browser cross-site request cannot hide its origin by omitting it");
  assert.doesNotThrow(() => sameOrigin(request({ origin: "https://public.example.com", host: "public.example.com" })));
  assert.doesNotThrow(() => sameOrigin(request({
    origin: "https://public.example.com", host: "10.0.0.4", "x-forwarded-host": "public.example.com",
  })), "behind a proxy the forwarded host is authoritative");
  assert.throws(() => sameOrigin(request({ origin: "https://evil.example", host: "public.example.com" })), (error) =>
    error instanceof ApiError && error.status === 403);
  assert.throws(() => sameOrigin(request({ origin: "not a url", host: "public.example.com" })), (error) =>
    error instanceof ApiError && error.status === 403);
});

withEnv({ APP_ORIGIN: "https://savour.example.com/" }, () => {
  assert.doesNotThrow(() => sameOrigin(request({ origin: "https://savour.example.com", host: "anything.internal" })));
  assert.throws(() => sameOrigin(request({ origin: "https://evil.example", host: "savour.example.com" })), (error) =>
    error instanceof ApiError && error.status === 403, "canonical origin cannot be spoofed with a Host header");
});

withEnv({ APP_ORIGIN: "not a url" }, () => {
  assert.throws(() => sameOrigin(request({ origin: "https://savour.example.com" })), (error) =>
    error instanceof ApiError && error.status === 500, "misconfigured APP_ORIGIN is a server error");
});

// --- JSON body limits -------------------------------------------------------------------------
assert.equal(BODY_LIMITS.auth, 16 * 1024);
assert.ok(BODY_LIMITS.complianceDocument > BODY_LIMITS.marketplace);
assert.ok(BODY_LIMITS.marketplace > BODY_LIMITS.menu);
assert.ok(BODY_LIMITS.menu > BODY_LIMITS.auth);
for (const [name, limit] of Object.entries(BODY_LIMITS)) {
  assert.ok(Number.isSafeInteger(limit) && limit > 0, `${name} has an invalid body limit`);
}

function jsonRequest(body, headers = {}) {
  return {
    method: "POST",
    nextUrl: new URL("https://public.example.com/"),
    headers: new Headers({ "content-type": "application/json", ...headers }),
    body: body === null ? null : new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(body));
        controller.close();
      },
    }),
  };
}
async function expectBodyError(requestObject, status, maxBytes) {
  await assert.rejects(() => readJson(requestObject, maxBytes), (error) => error instanceof ApiError && error.status === status);
}

assert.deepEqual(await readJson(jsonRequest('{"ok":true}')), { ok: true });
await expectBodyError(jsonRequest('{"ok":true}', { "content-type": "text/plain" }), 415);
await expectBodyError(jsonRequest('{"ok":true}', { "content-length": "9999" }), 413, 16);
await expectBodyError(jsonRequest(null), 400);
await expectBodyError(jsonRequest("   "), 400);
await expectBodyError(jsonRequest("{broken"), 400);
await expectBodyError(jsonRequest(`{"data":"${"x".repeat(100)}"}`), 413, 16); // enforced while streaming, not just via content-length

// --- Uniform error mapping --------------------------------------------------------------------
const authFailure = fail(new ApiError("Please sign in to continue.", 401, "AUTH_REQUIRED"));
assert.equal(authFailure.status, 401);
assert.equal(authFailure.body.error, "Please sign in to continue.");
assert.equal(authFailure.body.code, "AUTH_REQUIRED");
assert.match(authFailure.body.requestId, /^[a-f0-9]{24}$/);
assert.equal(authFailure.headers.get(AUTH_REQUIRED_HEADER), "1");
const plainFailure = fail(new ApiError("Your role doesn't allow this action.", 403));
assert.equal(plainFailure.status, 403);
assert.equal(plainFailure.headers.get(AUTH_REQUIRED_HEADER), null);
assert.equal(plainFailure.body.error, "Your role doesn't allow this action.");
assert.match(plainFailure.body.requestId, /^[a-f0-9]{24}$/);

const originalError = console.error;
console.error = () => {};
try {
  const unexpected = fail(new Error("connection string with secret=abc"));
  assert.equal(unexpected.status, 500);
  assert.equal(unexpected.body.error, "Something went wrong. Please try again.");
  assert.match(unexpected.body.requestId, /^[a-f0-9]{24}$/);
  assert.equal(JSON.stringify(unexpected.body).includes("secret"), false, "internal errors must not leak to clients");
} finally {
  console.error = originalError;
}

console.log("request-boundary: body limits, origin, hours, JSON parsing and error mapping OK");

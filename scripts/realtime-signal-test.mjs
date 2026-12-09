import assert from "node:assert/strict";
import { encodeSseComment, encodeSseEvent, parseSseBuffer } from "../src/lib/sse.ts";
import { signalChanged, workspaceSyncVersion } from "../src/lib/sync-version.ts";

// Version comparison drives every push; identical tokens must not refresh.
const a = { orders: "2|1|t1", feedback: "f1|r1" };
assert.equal(signalChanged(null, null), false, "two absences are not a change");
assert.equal(signalChanged(null, a), true, "first version is always a change");
assert.equal(signalChanged(a, { ...a }), false, "identical versions are a no-op");
assert.equal(signalChanged(a, { ...a, orders: "2|1|t2" }), true, "order token change");
assert.equal(signalChanged(a, { ...a, feedback: "f2|r1" }), true, "feedback token change");

// Snapshot tokens move only when the underlying facts move.
const base = { count: 1, paidCount: 1, latestCreated: "t1", latestStatus: "t1", latestEvent: "t1", latestFeedback: null, latestReply: null };
assert.equal(signalChanged(workspaceSyncVersion(base), workspaceSyncVersion({ ...base })), false);
assert.equal(signalChanged(workspaceSyncVersion(base), workspaceSyncVersion({ ...base, count: 2 })), true);
assert.equal(signalChanged(workspaceSyncVersion(base), workspaceSyncVersion({ ...base, latestFeedback: "t2" })), true);

// Frames split across chunk boundaries must be reassembled.
const first = encodeSseEvent("version", a);
const second = encodeSseEvent("ready", { orders: "", feedback: "" });
const combined = first + second;
let parsed = parseSseBuffer(combined.slice(0, Math.floor(first.length / 2)));
assert.equal(parsed.frames.length, 0, "a partial frame is never emitted");
parsed = parseSseBuffer(parsed.rest + combined.slice(Math.floor(first.length / 2)));
assert.equal(parsed.frames.length, 2);
assert.equal(parsed.frames[0].event, "version");
assert.deepEqual(JSON.parse(parsed.frames[0].data), a);
assert.equal(parsed.frames[1].event, "ready");

// Proxies may rewrite line endings and send comments (heartbeats); neither
// should produce a data frame.
parsed = parseSseBuffer(
  encodeSseComment("keep-alive").replace(/\n/g, "\r\n")
  + encodeSseEvent("version", "ping").replace(/\n/g, "\r\n"),
);
assert.equal(parsed.frames.length, 1);
assert.equal(parsed.frames[0].data, "ping");
assert.equal(parsed.rest, "");

// Multi-line payloads survive the round trip.
parsed = parseSseBuffer(encodeSseEvent("message", "a\nb"));
assert.equal(parsed.frames[0].data, "a\nb");

console.log("PASS: live-update signal and SSE framing");

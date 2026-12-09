/**
 * Fast, DB-free tests for the authentication primitives that previously had only slow HTTP smoke
 * coverage: password hashing, token shape validation, account links and the verification gate.
 */
import assert from "node:assert/strict";
import {
  ApiError, hashPassword, sha256, verificationRequired, verifyPassword,
} from "../src/lib/server.ts";
import { isAccountToken } from "../src/lib/account-tokens.ts";
import { accountLink } from "../src/lib/email.ts";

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

// --- Password hashing -------------------------------------------------------------------------
assert.equal(
  sha256("abc"),
  "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  "sha256 must stay stable: stored token hashes and audit hashes depend on it",
);
assert.equal(sha256(""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
assert.notEqual(sha256("abc"), sha256("abd"));

const password = "T3st-Correct-Horse-Battery";
const stored = await hashPassword(password);
assert.match(stored, /^[a-f0-9]{32}:[a-f0-9]{128}$/, "hash format is salt:derived-key");
assert.equal(await verifyPassword(password, stored), true);
assert.equal(await verifyPassword(`${password} `, stored), false, "passwords are not trimmed");
assert.equal(await verifyPassword("wrong-password", stored), false);
const rehashed = await hashPassword(password);
assert.notEqual(rehashed, stored, "every hash uses a fresh random salt");
assert.equal(await verifyPassword(password, rehashed), true);

for (const malformed of ["", "nocolon", "salt:deadbeef", `salt:${"g".repeat(128)}`, `salt:${"A".repeat(128)}`]) {
  assert.equal(await verifyPassword(password, malformed), false, `malformed hash must fail closed: ${malformed.slice(0, 16)}`);
}

// --- Account token shape ----------------------------------------------------------------------
const token43 = "A".repeat(43); // 32 random bytes encoded as base64url
assert.equal(isAccountToken(token43), true);
assert.equal(isAccountToken("a".repeat(32)), true);
assert.equal(isAccountToken("a".repeat(128)), true);
for (const bad of [
  "", "short", "a".repeat(31), "a".repeat(129),
  `${"a".repeat(42)}.`, `${"a".repeat(42)}/`, `${"a".repeat(42)}+`, `${"a".repeat(42)} `, `${"a".repeat(42)}=`,
]) {
  assert.equal(isAccountToken(bad), false, `token format must reject: ${JSON.stringify(bad.slice(-4))}`);
}

// --- Account links ----------------------------------------------------------------------------
const request = { nextUrl: new URL("http://127.0.0.1:3000/verify-email") };
withEnv({ APP_ORIGIN: "https://merchant.example.com/", NODE_ENV: "production" }, () => {
  assert.equal(
    accountLink(request, "/reset-password", "a+b/c="),
    "https://merchant.example.com/reset-password?token=a%2Bb%2Fc%3D",
    "canonical origin wins and token characters are URL-encoded",
  );
});
withEnv({ APP_ORIGIN: "", NODE_ENV: "test" }, () => {
  assert.equal(
    accountLink(request, "/verify-email", token43),
    `http://127.0.0.1:3000/verify-email?token=${token43}`,
  );
});

// --- Verification gate ------------------------------------------------------------------------
for (const value of [undefined, "", "false", "0", "yes"]) {
  withEnv({ REQUIRE_EMAIL_VERIFICATION: value }, () => {
    assert.equal(verificationRequired(), false, `${String(value)} must not enable the gate`);
  });
}
for (const value of ["true", " TRUE "]) {
  withEnv({ REQUIRE_EMAIL_VERIFICATION: value }, () => {
    assert.equal(verificationRequired(), true, `${String(value)} must enable the gate`);
  });
}
withEnv({
  NODE_ENV: "production", REQUIRE_EMAIL_VERIFICATION: undefined,
  RESEND_API_KEY: "re_test_key", EMAIL_FROM: "noreply@example.com",
}, () => {
  assert.equal(verificationRequired(), true, "production with email delivery must gate unverified accounts by default");
});
withEnv({
  NODE_ENV: "production", REQUIRE_EMAIL_VERIFICATION: "false",
  RESEND_API_KEY: "re_test_key", EMAIL_FROM: "noreply@example.com",
}, () => {
  assert.equal(verificationRequired(), false, "an explicit operator override still disables the gate");
});

// ApiError is the shared contract behind every auth failure response.
const authError = new ApiError("Please sign in to continue.", 401, "AUTH_REQUIRED");
assert.equal(authError.status, 401);
assert.equal(authError.code, "AUTH_REQUIRED");

console.log("auth-security: password hashing, token format, account links and verification gate OK");

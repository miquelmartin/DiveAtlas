import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPair, SignJWT } from "jose";
import { MicrosoftAuth, verifyMicrosoftIdentity } from "../auth.js";

const origin = "https://dive.example.test";
const clientId = "client";
const sessionSecret = Buffer.alloc(32, 7).toString("base64url");
let auth;
let tokenRequest;
let identityRequest;

beforeEach(() => {
  auth = new MicrosoftAuth({
    origin, clientId, clientSecret: "configured-secret", sessionSecret,
    fetchToken: async (url, options) => {
      tokenRequest = { url, options };
      return Response.json({ id_token: "verified-by-test" });
    },
    verifyIdentity: async (token, options) => {
      identityRequest = { token, options };
      return { id: "verified-tenant:verified-object", name: "Verified" };
    },
  });
});

test("OAuth uses fixed callback, code flow, PKCE, state and nonce in short-lived secure cookie", async () => {
  const response = await auth.handle(new Request(`${origin}/api/auth/login?redirect=https://evil.example`));
  assert.equal(response.status, 302);
  const location = new URL(response.headers.Location);
  assert.equal(location.origin, "https://login.microsoftonline.com");
  assert.equal(location.searchParams.get("redirect_uri"), `${origin}/api/auth/callback`);
  assert.equal(location.searchParams.get("response_type"), "code");
  assert.equal(location.searchParams.get("code_challenge_method"), "S256");
  assert.ok(location.searchParams.get("state"));
  assert.ok(location.searchParams.get("nonce"));
  assert.match(response.headers["Set-Cookie"], /HttpOnly; Secure; SameSite=Lax; Max-Age=600/);
});

test("callback rejects missing/mismatched browser state before exchanging any code", async () => {
  tokenRequest = undefined;
  await assert.rejects(auth.handle(new Request(`${origin}/api/auth/callback?code=stolen&state=bad`)), { status: 400 });
  assert.equal(tokenRequest, undefined);
  const login = await auth.handle(new Request(`${origin}/api/auth/login`));
  await assert.rejects(auth.handle(new Request(`${origin}/api/auth/callback?code=stolen&state=bad`, {
    headers: { cookie: login.headers["Set-Cookie"].split(";")[0] },
  })), { status: 400 });
  assert.equal(tokenRequest, undefined);
});

test("verified callback produces account-bound session and CSRF-protected local logout", async () => {
  const login = await auth.handle(new Request(`${origin}/api/auth/login`));
  const location = new URL(login.headers.Location);
  const callback = await auth.handle(new Request(`${origin}/api/auth/callback?code=code&state=${location.searchParams.get("state")}`, {
    headers: { cookie: login.headers["Set-Cookie"].split(";")[0] },
  }));
  assert.equal(callback.headers.Location, origin);
  assert.equal(tokenRequest.options.body.get("grant_type"), "authorization_code");
  assert.equal(tokenRequest.options.body.get("redirect_uri"), `${origin}/api/auth/callback`);
  assert.ok(tokenRequest.options.body.get("code_verifier"));
  assert.equal(identityRequest.options.nonce, location.searchParams.get("nonce"));
  const sessionCookie = callback.cookies.find((item) => item.name === "__Host-diveatlas");
  assert.equal(sessionCookie.httpOnly && sessionCookie.secure, true);
  const cookie = `${sessionCookie.name}=${sessionCookie.value}`;
  const session = await auth.session(new Request(origin, { headers: { cookie } }));
  assert.equal(session.user.id, "verified-tenant:verified-object");
  assert.equal(auth.validCsrf(session, session.csrfToken), true);
  assert.equal(auth.validCsrf(session, "wrong"), false);
  await assert.rejects(auth.handle(new Request(`${origin}/api/auth/logout`, { method: "POST", headers: { cookie, origin } })), { status: 403 });
  const logout = await auth.handle(new Request(`${origin}/api/auth/logout`, {
    method: "POST", headers: { cookie, origin, "x-csrf-token": session.csrfToken },
  }));
  assert.equal(logout.jsonBody.status, "unauthenticated");
  assert.match(logout.headers["Set-Cookie"], /Max-Age=0/);
});

test("sessions reject tampering, expiry, wrong purpose, and unsigned principal headers", async () => {
  assert.equal(await auth.session(new Request(origin, { headers: { "x-ms-client-principal": "pretend-owner" } })), null);
  for (const token of ["bad", await auth.sign({ user: { id: "owner" }, csrfToken: "x" }, "oauth", 60),
    await auth.sign({ user: { id: "owner" }, csrfToken: "x" }, "session", -1)]) {
    assert.equal(await auth.session(new Request(origin, { headers: { cookie: `__Host-diveatlas=${token}` } })), null);
  }
});

test("identity confirmation requires verified sign-in and returns only the caller's identifiers", async () => {
  const request = new Request(`${origin}/api/auth/identity?next=https://evil.example`, {
    headers: { "x-ms-client-principal": "pretend-owner" },
  });
  const login = await auth.handle(request);
  assert.equal(login.status, 302);
  const state = new URL(login.headers.Location).searchParams.get("state");
  const callback = await auth.handle(new Request(`${origin}/api/auth/callback?code=code&state=${state}`, {
    headers: { cookie: login.headers["Set-Cookie"].split(";")[0] },
  }));
  assert.equal(callback.headers.Location, `${origin}/api/auth/identity`);
  const session = callback.cookies.find((item) => item.name === "__Host-diveatlas");
  const identity = await auth.handle(new Request(callback.headers.Location, {
    headers: { cookie: `${session.name}=${session.value}` },
  }));
  assert.equal(identity.status, 200);
  assert.deepEqual(Object.keys(identity.jsonBody).sort(), ["name", "notice", "objectId", "tenantId"]);
  assert.equal(identity.jsonBody.tenantId, "verified-tenant");
  assert.equal(identity.jsonBody.objectId, "verified-object");
  assert.equal(identity.headers["Cache-Control"], "no-store");
});

test("Microsoft token verification binds issuer, audience, tenant/object and nonce without trusting email", async () => {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const tid = "11111111-1111-4111-8111-111111111111";
  const oid = "22222222-2222-4222-8222-222222222222";
  const issue = (overrides = {}, issuer = `https://login.microsoftonline.com/${tid}/v2.0`) =>
    new SignJWT({ tid, oid, nonce: "nonce", ver: "2.0", name: "User", email: "owner@example.test", ...overrides })
      .setProtectedHeader({ alg: "RS256" }).setSubject("subject").setAudience(clientId)
      .setIssuer(issuer).setIssuedAt().setExpirationTime("5m").sign(privateKey);
  const options = { clientId, nonce: "nonce", keys: publicKey };
  assert.deepEqual(await verifyMicrosoftIdentity(await issue(), options), { id: `${tid}:${oid}`, name: "User" });
  await assert.rejects(verifyMicrosoftIdentity(await issue({ nonce: "wrong" }), options));
  await assert.rejects(verifyMicrosoftIdentity(await issue({ tid: "invalid" }), options));
  await assert.rejects(verifyMicrosoftIdentity(await issue({}, "https://evil.example"), options));
  await assert.rejects(verifyMicrosoftIdentity(await issue(), { ...options, clientId: "another-app" }));
});

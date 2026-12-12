import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPair, SignJWT } from "jose";
import { MicrosoftAuth, verifyMicrosoftIdentity } from "../auth.js";
import { createApi } from "../api.js";
import { memoryBlobStore } from "../../tests/fixtures/memory-blob-store.js";

const origin = "https://dive.example.test";
const clientId = "client";
const sessionSecret = Buffer.alloc(32, 7).toString("base64url");
let auth;
let tokenRequest;
let identityRequest;
let store;

beforeEach(() => {
  ({ store } = memoryBlobStore());
  auth = new MicrosoftAuth({
    origin, clientId, clientSecret: "configured-secret", sessionSecret, loadStore: () => store,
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

function start({ path = "/api/auth/login", remember = true, from = origin } = {}) {
  return auth.handle(new Request(`${origin}${path}`, {
    method: "POST", headers: { origin: from }, body: new URLSearchParams(remember ? { remember: "1" } : {}),
  }));
}

function finish(login, previous = "") {
  const state = new URL(login.headers.Location).searchParams.get("state");
  return auth.handle(new Request(`${origin}/api/auth/callback?code=code&state=${state}&remember=1`, {
    headers: { cookie: [login.headers["Set-Cookie"].split(";")[0], previous].filter(Boolean).join("; ") },
  }));
}

const sessionCookie = callback => callback.cookies.find(item => item.name === "__Host-diveatlas");
const cookieHeader = ({ name, value }) => `${name}=${value}`;
const readSession = cookie => auth.session(new Request(origin, { headers: { cookie } }));

test("OAuth uses fixed callback, code flow, PKCE, state and nonce in short-lived secure cookie", async () => {
  const response = await start({ path: "/api/auth/login?redirect=https://evil.example" });
  assert.equal(response.status, 303);
  const location = new URL(response.headers.Location);
  assert.equal(location.origin, "https://login.microsoftonline.com");
  assert.equal(location.searchParams.get("redirect_uri"), `${origin}/api/auth/callback`);
  assert.equal(location.searchParams.get("response_type"), "code");
  assert.equal(location.searchParams.get("code_challenge_method"), "S256");
  assert.equal(location.searchParams.get("prompt"), "select_account");
  assert.ok(location.searchParams.get("state"));
  assert.ok(location.searchParams.get("nonce"));
  assert.match(response.headers["Set-Cookie"], /HttpOnly; Secure; SameSite=Lax; Max-Age=600/);
  await assert.rejects(start({ from: "https://other.example" }), { status: 403 });
});

test("callback rejects missing/mismatched browser state before exchanging any code", async () => {
  tokenRequest = undefined;
  await assert.rejects(auth.handle(new Request(`${origin}/api/auth/callback?code=stolen&state=bad`)), { status: 400 });
  assert.equal(tokenRequest, undefined);
  const login = await start();
  await assert.rejects(auth.handle(new Request(`${origin}/api/auth/callback?code=stolen&state=bad`, {
    headers: { cookie: login.headers["Set-Cookie"].split(";")[0] },
  })), { status: 400 });
  assert.equal(tokenRequest, undefined);
});

test("choosing a year does not extend the ten-minute Microsoft sign-in flow", async t => {
  const now = Date.now();
  t.mock.timers.enable({ apis: ["Date"], now });
  const login = await start();
  t.mock.timers.setTime(now + 600_000);
  tokenRequest = undefined;
  await assert.rejects(finish(login), { status: 400 });
  assert.equal(tokenRequest, undefined);
});

test("verified callback produces account-bound session and CSRF-protected local logout", async () => {
  const login = await start();
  const location = new URL(login.headers.Location);
  const callback = await finish(login);
  assert.equal(callback.headers.Location, origin);
  assert.equal(tokenRequest.options.body.get("grant_type"), "authorization_code");
  assert.equal(tokenRequest.options.body.get("redirect_uri"), `${origin}/api/auth/callback`);
  assert.ok(tokenRequest.options.body.get("code_verifier"));
  assert.equal(identityRequest.options.nonce, location.searchParams.get("nonce"));
  const issued = sessionCookie(callback);
  assert.equal(issued.httpOnly && issued.secure, true);
  assert.equal(issued.path, "/");
  assert.equal(issued.sameSite, "Lax");
  const cookie = cookieHeader(issued);
  const session = await readSession(cookie);
  assert.equal(session.user.id, "verified-tenant:verified-object");
  assert.equal(auth.validCsrf(session, session.csrfToken), true);
  assert.equal(auth.validCsrf(session, "wrong"), false);
  await assert.rejects(auth.handle(new Request(`${origin}/api/auth/logout`, { method: "POST", headers: { cookie, origin } })), { status: 403 });
  await assert.rejects(auth.handle(new Request(`${origin}/api/auth/logout`, {
    method: "POST", headers: { cookie, origin: "https://other.example", "x-csrf-token": session.csrfToken },
  })), { status: 403 });
  const logout = await auth.handle(new Request(`${origin}/api/auth/logout`, {
    method: "POST", headers: { cookie, origin, "x-csrf-token": session.csrfToken },
  }));
  assert.equal(logout.jsonBody.status, "unauthenticated");
  assert.match(logout.headers["Set-Cookie"], /Max-Age=0/);
  assert.equal(await readSession(cookie), null);
});

for (const [mode, remember, seconds] of [["remembered", true, 365 * 86400], ["shared", false, 8 * 3600]]) {
  test(`${mode} sign-in expires from callback, not the last visit`, async t => {
    const now = Date.now();
    t.mock.timers.enable({ apis: ["Date"], now });
    const login = await start({ remember });
    const authenticatedAt = now + 120_000;
    t.mock.timers.setTime(authenticatedAt);
    const issued = sessionCookie(await finish(login));
    assert.equal(issued.maxAge, remember ? seconds : undefined);
    assert.equal(issued.expires, undefined);
    const cookie = cookieHeader(issued);
    for (const ms of [1, seconds * 1000 - 1]) {
      t.mock.timers.setTime(authenticatedAt + ms);
      assert.equal((await readSession(cookie)).user.id, "verified-tenant:verified-object");
    }
    t.mock.timers.setTime(authenticatedAt + seconds * 1000);
    assert.equal(await readSession(cookie), null);
  });
}

function legacyToken(payload, lifetime) {
  return new SignJWT(payload).setProtectedHeader({ alg: "HS256" }).setIssuer(origin)
    .setAudience(clientId).setIssuedAt().setExpirationTime(lifetime).sign(Buffer.from(sessionSecret, "base64url"));
}

test("legacy eight-hour sessions cannot authenticate or be upgraded; unfinished old flows get only a short session", async () => {
  const flow = await legacyToken({ purpose: "oauth", state: "state", verifier: "verifier", nonce: "nonce" }, "10m");
  const legacySession = await legacyToken({ purpose: "session", user: { id: "owner" }, csrfToken: "x" }, "8h");
  assert.equal(await auth.session(new Request(origin, { headers: { "x-ms-client-principal": "pretend-owner" } })), null);
  for (const token of ["bad", flow, legacySession]) assert.equal(await readSession(`__Host-diveatlas=${token}`), null);
  const callback = await auth.handle(new Request(`${origin}/api/auth/callback?code=code&state=state&remember=1`, {
    headers: { cookie: `__Host-diveatlas-flow=${flow}; __Host-diveatlas=${legacySession}` },
  }));
  assert.equal(sessionCookie(callback).maxAge, undefined);
});

test("remembering an identity never remembers admission; switching accounts replaces only this browser's session", async () => {
  const api = createApi({ origin, auth, loadAccess: () => ({ store, ownerId: "owner" }) });
  const request = (path, cookie) => api(new Request(`${origin}/api/${path}`, { headers: { cookie } }));
  const cookie = cookieHeader(sessionCookie(await finish(await start())));
  const otherDevice = cookieHeader(sessionCookie(await finish(await start())));
  const session = await readSession(cookie);
  await store.createInvitation({ id: "invite", expiresAt: new Date(Date.now() + 60_000).toISOString() });
  await store.redeemInvitation("invite", session.user);
  assert.equal((await request("library", cookie)).status, 200);
  await store.setAccess(session.user.id, "denied");
  assert.equal((await request("session", cookie)).jsonBody.status, "denied");
  assert.equal((await request("library", cookie)).status, 403);
  auth.verifyIdentity = async () => ({ id: "another:account", name: "Other" });
  const switched = cookieHeader(sessionCookie(await finish(await start({ remember: false }), cookie)));
  assert.equal(await readSession(cookie), null);
  assert.deepEqual((await readSession(otherDevice)).user, session.user);
  const other = (await request("session", switched)).jsonBody;
  assert.equal(other.user.id, "another:account");
  assert.notEqual(other.csrfToken, session.csrfToken);
  assert.equal(other.status, "uninvited");
});

test("session storage failures neither authenticate callers nor confirm failed logout", async () => {
  const cookie = cookieHeader(sessionCookie(await finish(await start())));
  const { csrfToken } = await readSession(cookie);
  const api = createApi({ origin, auth, loadAccess: () => ({ store, ownerId: "owner" }), log: () => {} });
  const unavailable = () => { throw new Error("storage unavailable"); };
  store.deleteSession = unavailable;
  await assert.rejects(auth.handle(new Request(`${origin}/api/auth/logout`, {
    method: "POST", headers: { origin, cookie, "x-csrf-token": csrfToken },
  })), /storage unavailable/);
  store.getSession = unavailable;
  assert.equal((await api(new Request(`${origin}/api/library`, { headers: { cookie } }))).status, 503);
});

test("identity confirmation requires verified sign-in and returns only the caller's identifiers", async () => {
  const request = new Request(`${origin}/api/auth/identity?next=https://evil.example`, {
    headers: { "x-ms-client-principal": "pretend-owner" },
  });
  const prompt = await auth.handle(request);
  assert.equal(prompt.status, 200);
  assert.match(prompt.body, /Keep me signed in/);
  const callback = await finish(await start({ path: "/api/auth/identity", remember: false }));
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

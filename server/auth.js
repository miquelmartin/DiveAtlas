import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { createRemoteJWKSet, decodeJwt, jwtVerify, SignJWT } from "jose";
import { HttpError } from "./library.js";
import { signInPage } from "./sign-in.js";

const SESSION_COOKIE = "__Host-diveatlas";
const FLOW_COOKIE = "__Host-diveatlas-flow";
const REMEMBER_SECONDS = 365 * 86400;
const SHARED_SECONDS = 8 * 3600;
const REMEMBER_CHOICE = "remember=1";
const authority = "https://login.microsoftonline.com/common/oauth2/v2.0";
const microsoftKeys = createRemoteJWKSet(new URL("https://login.microsoftonline.com/common/discovery/v2.0/keys"));
const guid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const random = () => randomBytes(32).toString("base64url");
const equal = (left, right) => typeof left === "string" && typeof right === "string" &&
  Buffer.byteLength(left) === Buffer.byteLength(right) &&
  timingSafeEqual(Buffer.from(left), Buffer.from(right));
const cookie = (name, value, maxAge) => `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

function cookies(request) {
  return Object.fromEntries((request.headers.get("cookie") ?? "").split(";")
    .map((part) => part.trim().split("=")).filter(([key, value]) => key && value));
}

export async function verifyMicrosoftIdentity(idToken, { clientId, nonce, keys = microsoftKeys }) {
  const decoded = decodeJwt(idToken);
  if (!guid.test(decoded.tid)) throw new Error("Invalid Microsoft tenant");
  const issuer = `https://login.microsoftonline.com/${decoded.tid}/v2.0`;
  const { payload } = await jwtVerify(idToken, keys, {
    algorithms: ["RS256"],
    issuer,
    audience: clientId,
    requiredClaims: ["exp", "iat", "sub", "tid", "oid", "nonce"],
    clockTolerance: 5,
    maxTokenAge: "10m",
  });
  if (payload.ver !== "2.0" || !guid.test(payload.oid) || !equal(payload.nonce, nonce)) {
    throw new Error("Invalid Microsoft identity");
  }
  return {
    id: `${payload.tid.toLowerCase()}:${payload.oid.toLowerCase()}`,
    name: typeof payload.name === "string" ? payload.name.slice(0, 200) : "Microsoft account",
  };
}

export class MicrosoftAuth {
  constructor({ origin, clientId, clientSecret, sessionSecret, loadStore, fetchToken = fetch, verifyIdentity = verifyMicrosoftIdentity }) {
    if (!origin || new URL(origin).origin !== origin || new URL(origin).protocol !== "https:" ||
        !clientId || !clientSecret || !sessionSecret || Buffer.from(sessionSecret, "base64url").length < 32) {
      throw new Error("HTTPS origin, Microsoft client credentials and a 32-byte session signing key are required");
    }
    this.origin = origin;
    this.clientId = clientId;
    this.clientSecret = clientSecret;
    this.key = Buffer.from(sessionSecret, "base64url");
    this.loadStore = loadStore;
    this.fetchToken = fetchToken;
    this.verifyIdentity = verifyIdentity;
  }

  signFlow(payload) {
    return new SignJWT({ ...payload, purpose: "oauth" }).setProtectedHeader({ alg: "HS256" })
      .setIssuer(this.origin).setAudience(this.clientId).setIssuedAt()
      .setExpirationTime("10m").sign(this.key);
  }

  async verifyFlow(token) {
    if (!token) return null;
    try {
      const { payload } = await jwtVerify(token, this.key, {
        algorithms: ["HS256"], issuer: this.origin, audience: this.clientId,
        requiredClaims: ["exp", "iat"], maxTokenAge: "10m",
      });
      return payload.purpose === "oauth" ? payload : null;
    } catch (error) {
      if (error.code?.startsWith("ERR_JWT") || error.code?.startsWith("ERR_JWS") || error.code?.startsWith("ERR_JOSE")) return null;
      throw error;
    }
  }

  sessionKey(token) {
    if (!/^[rs]\.[A-Za-z0-9_-]{43}$/.test(token ?? "")) return null;
    // A blob name is not a bearer credential; rotating the secret also invalidates lookups.
    const digest = createHmac("sha256", this.key).update(token).digest("hex");
    return `${token.startsWith("r.") ? "remembered" : "short"}/${digest}`;
  }

  async session(request) {
    const key = this.sessionKey(cookies(request)[SESSION_COOKIE]);
    if (!key) return null;
    const record = await this.loadStore().getSession(key);
    return record && Number.isSafeInteger(record.expiresAt) && Date.now() < record.expiresAt &&
      typeof record.user?.id === "string" && typeof record.csrfToken === "string"
      ? { user: record.user, csrfToken: record.csrfToken } : null;
  }

  validCsrf(session, token) {
    return equal(session.csrfToken, token);
  }

  async handle(request) {
    const url = new URL(request.url);
    const identityPath = "/api/auth/identity";
    const signIn = url.pathname === "/api/auth/login" || url.pathname === identityPath;
    if (url.pathname === identityPath && request.method === "GET") {
      const session = await this.session(request);
      if (session) {
        const [tenantId, objectId] = session.user.id.split(":");
        return {
          status: 200,
          headers: { ...headers, "Content-Type": "application/json; charset=utf-8", "Referrer-Policy": "no-referrer" },
          jsonBody: {
            name: session.user.name, tenantId, objectId,
            notice: "This identifies only the Microsoft account you signed in with. No access or owner role has been assigned by this page.",
          },
        };
      }
    }
    if (signIn && request.method === "GET") {
      return {
        status: 200,
        headers: {
          ...headers, "Content-Type": "text/html; charset=utf-8", "Referrer-Policy": "same-origin",
          "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
        },
        body: signInPage,
      };
    }
    if (signIn && request.method === "POST") {
      if (request.headers.get("origin") !== this.origin) throw new HttpError(403, "csrf", "Start sign-in from DiveAtlas");
      if (request.headers.get("content-type")?.split(";")[0] !== "application/x-www-form-urlencoded") {
        throw new HttpError(415, "invalid_signin", "Use the DiveAtlas sign-in form");
      }
      if (Number(request.headers.get("content-length")) > REMEMBER_CHOICE.length) {
        throw new HttpError(400, "invalid_signin", "Invalid sign-in choice");
      }
      const choice = await request.text();
      if (choice !== "" && choice !== REMEMBER_CHOICE) throw new HttpError(400, "invalid_signin", "Invalid sign-in choice");
      const verifier = random();
      const state = random();
      const nonce = random();
      const flow = await this.signFlow({ verifier, state, nonce, identify: url.pathname === identityPath, remember: choice === REMEMBER_CHOICE });
      const login = new URL(`${authority}/authorize`);
      login.search = new URLSearchParams({
        client_id: this.clientId,
        response_type: "code",
        redirect_uri: `${this.origin}/api/auth/callback`,
        response_mode: "query",
        scope: "openid profile",
        state,
        nonce,
        code_challenge: createHash("sha256").update(verifier).digest("base64url"),
        code_challenge_method: "S256",
        prompt: "select_account",
      }).toString();
      return { status: 303, headers: { ...headers, Location: login.href, "Set-Cookie": cookie(FLOW_COOKIE, flow, 600) } };
    }
    if (url.pathname === "/api/auth/callback" && request.method === "GET") {
      const flow = await this.verifyFlow(cookies(request)[FLOW_COOKIE]);
      const code = url.searchParams.get("code");
      if (!flow || !equal(flow.state, url.searchParams.get("state")) || !code || url.searchParams.has("error")) {
        throw new HttpError(400, "invalid_signin", "Sign-in expired or was declined; start again");
      }
      const response = await this.fetchToken(`${authority}/token`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: this.clientId,
          client_secret: this.clientSecret,
          grant_type: "authorization_code",
          code,
          redirect_uri: `${this.origin}/api/auth/callback`,
          code_verifier: flow.verifier,
        }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) throw new HttpError(401, "invalid_signin", "Microsoft could not complete sign-in; start again");
      const tokens = await response.json();
      let user;
      try {
        user = await this.verifyIdentity(tokens.id_token, { clientId: this.clientId, nonce: flow.nonce });
      } catch {
        throw new HttpError(401, "invalid_identity", "Microsoft identity could not be verified; start again");
      }
      // An OAuth flow already in flight at rollout had no choice; never upgrade it.
      const remember = flow.remember === true;
      const seconds = remember ? REMEMBER_SECONDS : SHARED_SECONDS;
      const token = `${remember ? "r" : "s"}.${random()}`;
      const store = this.loadStore();
      await store.createSession(this.sessionKey(token), { user, csrfToken: random(), expiresAt: Date.now() + seconds * 1000 });
      const previous = this.sessionKey(cookies(request)[SESSION_COOKIE]);
      if (previous) await store.deleteSession(previous);
      return {
        status: 302,
        headers: { ...headers, Location: flow.identify ? `${this.origin}${identityPath}` : this.origin },
        cookies: [
          { name: FLOW_COOKIE, value: "", path: "/", httpOnly: true, secure: true, sameSite: "Lax", maxAge: 0 },
          { name: SESSION_COOKIE, value: token, path: "/", httpOnly: true, secure: true, sameSite: "Lax",
            ...(remember ? { maxAge: seconds } : {}) },
        ],
      };
    }
    if (url.pathname === "/api/auth/logout" && request.method === "POST") {
      const session = await this.session(request);
      if (!session) throw new HttpError(401, "unauthenticated", "Already signed out");
      if (request.headers.get("origin") !== this.origin || !this.validCsrf(session, request.headers.get("x-csrf-token"))) {
        throw new HttpError(403, "csrf", "Refresh this page before signing out");
      }
      await this.loadStore().deleteSession(this.sessionKey(cookies(request)[SESSION_COOKIE]));
      return {
        status: 200,
        headers: { ...headers, "Set-Cookie": cookie(SESSION_COOKIE, "", 0) },
        jsonBody: { status: "unauthenticated" },
      };
    }
    throw new HttpError(404, "not_found", "Endpoint not found");
  }
}

import { generateKeyPairSync, sign } from "node:crypto";
import express from "express";
import request from "supertest";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { authAccounts, authUsers, createDb, instanceUserRoles } from "@paperclipai/db";
import { checkEntraLinks, resolveEntraConfig } from "../auth/entra.js";
import { createBetterAuthHandler, createBetterAuthInstance, resolveBetterAuthSessionFromHeaders } from "../auth/better-auth.js";
import type { Config } from "../config.js";
import {
  getEmbeddedPostgresTestSupport,
  startEmbeddedPostgresTestDatabase,
} from "./helpers/embedded-postgres.js";

const origin = "https://paperclip.example.org";
const config = {
  deploymentMode: "authenticated", deploymentExposure: "private",
  authBaseUrlMode: "explicit", authPublicBaseUrl: origin, authDisableSignUp: false,
} as Config;
const entra = resolveEntraConfig(config, {
  PAPERCLIP_ENTRA_MODE: "optional",
  PAPERCLIP_ENTRA_TENANT_ID: "aaaaaaab-1111-4111-8111-111111111111",
  PAPERCLIP_ENTRA_CLIENT_ID: "aaaaaaac-2222-4222-8222-222222222222",
  PAPERCLIP_ENTRA_CLIENT_SECRET: "test-only",
})!;
const required = { ...entra, mode: "required" as const };
const credentials = { name: "Ada", email: "ada@example.org", password: "local-test-password" };
const oid = "aaaaaaad-3333-4333-8333-333333333333";
const authority = "https://login.microsoftonline.com/" + entra.tenantId;
type Auth = ReturnType<typeof createBetterAuthInstance>;

// Only the two external Microsoft endpoints are fixtures. Exercise the real
// authorize URL, state cookies, token verification, Drizzle and session path.
const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
function microsoftFixture(claims: Record<string, unknown> = {}) {
  const now = Math.floor(Date.now() / 1000);
  const encode = (data: object) => Buffer.from(JSON.stringify(data)).toString("base64url");
  const input = encode({ alg: "RS256", kid: "test" }) + "." + encode({
    aud: entra.clientId, iss: entra.issuer, tid: entra.tenantId, sub: "subject", oid,
    iat: now, exp: now + 600, name: credentials.name, email: credentials.email, ...claims,
  });
  const idToken = input + "." + sign("RSA-SHA256", Buffer.from(input), keys.privateKey).toString("base64url");
  vi.stubGlobal("fetch", async (url: string | URL | Request) => {
    const endpoint = url instanceof Request ? url.url : String(url);
    if (endpoint === authority + "/discovery/v2.0/keys") {
      return Response.json({ keys: [{ ...keys.publicKey.export({ format: "jwk" }), kid: "test", alg: "RS256" }] });
    }
    if (endpoint === authority + "/oauth2/v2.0/token") {
      return Response.json({ id_token: idToken, access_token: "test-access", refresh_token: "test-refresh", expires_in: 300 });
    }
    throw new Error("Unexpected external request in Entra test");
  });
}

function cookies(response: Response) {
  return response.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ");
}

function call(auth: Auth, path: string, cookie = "", body?: object) {
  return auth.handler(new Request(origin + "/api/auth/" + path, {
    method: body ? "POST" : "GET",
    headers: { origin, cookie, "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  }));
}

const login = {
  provider: "microsoft", disableRedirect: true,
  callbackURL: origin + "/issues", errorCallbackURL: origin + "/auth",
};

async function authorize(auth: Auth, session = "", claims?: Record<string, unknown>) {
  microsoftFixture(claims);
  const start = await call(auth, session ? "link-social" : "sign-in/social", session, login);
  expect(start.status).toBe(200);
  const url = new URL((await start.json()).url);
  expect(url.origin + url.pathname).toBe(authority + "/oauth2/v2.0/authorize");
  expect(url.searchParams.get("client_id")).toBe(entra.clientId);
  expect(url.searchParams.get("redirect_uri")).toBe(origin + "/api/auth/callback/microsoft");
  expect(url.searchParams.get("scope")?.split(" ").sort()).toEqual(["email", "openid", "profile"]);
  expect(url.searchParams.get("code_challenge_method")).toBe("S256");
  const params = new URLSearchParams({ state: url.searchParams.get("state")!, code: "fixture" });
  const cookie = [session, cookies(start)].filter(Boolean).join("; ");
  const result = await call(auth, "callback/microsoft?" + params, cookie);
  expect(result.status).toBe(302);
  return result;
}

const support = await getEmbeddedPostgresTestSupport();
describe.skipIf(!support.supported)("Microsoft sign-in with a migrated Paperclip database", () => {
  let database: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>>;
  let db: ReturnType<typeof createDb>;
  let optional: Auth;
  let passwordSession: string;
  let userId: string;

  beforeAll(async () => {
    vi.stubEnv("BETTER_AUTH_SECRET", "isolated-test-signing-key-for-entra-integration");
    vi.stubEnv("PAPERCLIP_AUTH_RATE_LIMIT_ENABLED", "false");
    database = await startEmbeddedPostgresTestDatabase("paperclip-entra-");
    db = createDb(database.connectionString);
    optional = createBetterAuthInstance(db, config, [origin], entra);
  }, 60_000);

  beforeEach(async () => {
    if (userId) {
      await db.delete(instanceUserRoles).where(eq(instanceUserRoles.userId, userId));
      await db.delete(authUsers).where(eq(authUsers.id, userId));
    }
    const signup = await call(optional, "sign-up/email", "", credentials);
    expect(signup.status).toBe(200);
    passwordSession = cookies(signup);
    userId = (await signup.json()).user.id;
    await db.insert(instanceUserRoles).values({ userId, role: "instance_admin" });
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await database?.cleanup();
  });

  it("starts sign-in through the Express mount without exposing the client secret", async () => {
    const app = express();
    app.use(express.json());
    app.all("/api/auth/{*authPath}", createBetterAuthHandler(optional));
    const res = await request(app).post("/api/auth/sign-in/social").set("Origin", origin).send(login);
    expect(res.status).toBe(200);
    expect(res.body.url).toContain(authority + "/oauth2/v2.0/authorize");
    expect(res.text).not.toContain(entra.clientSecret);
    expect(res.body.redirect).toBe(false);
  });

  it("requires a signed-in account to link and rejects caller-supplied scopes", async () => {
    expect((await call(optional, "link-social", "", login)).status).toBe(401);
    expect((await call(optional, "sign-in/social", "", { ...login, scopes: ["User.Read"] })).status).toBe(400);
    await expect(checkEntraLinks(db, required)).rejects.toThrow(/administrator/);
  });

  it("does not create new users or silently link matching emails", async () => {
    for (const email of [credentials.email, "new@example.org"]) {
      const attempt = await authorize(optional, "", { email });
      expect(attempt.headers.get("location")).toMatch(/\/auth\?error=/);
      expect(cookies(attempt)).not.toContain("session_token");
    }
    expect(await db.select().from(authUsers)).toHaveLength(1);
    expect(await db.select().from(authAccounts)).toHaveLength(1);
  });

  it("rejects the wrong directory, application and account email when linking", async () => {
    for (const claims of [{ tid: "other" }, { iss: "https://other.example.org" }, { aud: "other" }, { email: "someone@example.org" }]) {
      const attempt = await authorize(optional, passwordSession, claims);
      expect(attempt.headers.get("location")).toMatch(/\/auth\?error=/);
    }
    expect(await db.select().from(authAccounts)).toHaveLength(1);
  });

  it("links the original user, retains no tokens and enforces Microsoft-only access at cutover", async () => {
    for (let n = 0; n < 2; n++) {
      expect((await authorize(optional, passwordSession)).headers.get("location")).toBe(login.callbackURL);
    }
    const accounts = await db.select().from(authAccounts);
    expect(accounts).toHaveLength(2);
    expect(accounts.find((row) => row.providerId === "microsoft")).toMatchObject({
      userId, accountId: oid, issuer: entra.issuer, accessToken: null, refreshToken: null, idToken: null,
    });
    await expect(checkEntraLinks(db, required)).resolves.toBeUndefined();
    await expect(checkEntraLinks(db, { ...required, issuer: "other" })).rejects.toThrow(/tenant/);
    const microsoftSession = await authorize(optional);
    expect(microsoftSession.headers.get("location")).toBe(login.callbackURL);
    const otherIdentity = await authorize(optional, "", { oid: "different-object" });
    expect(otherIdentity.headers.get("location")).toMatch(/\/auth\?error=/);
    const enforced = createBetterAuthInstance(db, config, [origin], required);
    for (const path of ["sign-up/email", "sign-in/email", "link-social", "unlink-account"]) {
      expect((await call(enforced, path, passwordSession, credentials)).status).toBe(404);
    }
    expect(await (await call(enforced, "get-session", passwordSession)).json()).toBeNull();
    expect(await (await call(enforced, "get-session", cookies(microsoftSession))).json()).toBeNull();
    const signedIn = await authorize(enforced);
    expect(signedIn.headers.get("location")).toBe(login.callbackURL);
    const session = await call(enforced, "get-session", cookies(signedIn));
    expect((await session.json()).user.id).toBe(userId);
    const board = await resolveBetterAuthSessionFromHeaders(enforced, new Headers({ cookie: cookies(signedIn) }));
    expect(board?.user?.id).toBe(userId);
    const list = await call(enforced, "list-accounts", cookies(signedIn));
    expect(await list.json()).toContainEqual(expect.objectContaining({ providerId: "microsoft" }));
  });
});

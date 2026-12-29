import { createHmac } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { authAccounts, instanceUserRoles, type Db } from "@paperclipai/db";
import type { Config } from "../config.js";
import { isCloudManagedInstance } from "../services/cloud-instance.js";
import { resolveWorkspaceHandoffLocalKey } from "./workspace-login-handoff.js";

const GUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const PERSONAL_ACCOUNTS = "9188040d-6c67-4c5b-b112-36a304b66dad";

export type EntraConfig = {
  mode: "optional" | "required";
  tenantId: string;
  clientId: string;
  clientSecret: string;
  issuer: string;
};

export function resolveEntraConfig(
  config: Pick<Config, "deploymentMode" | "authBaseUrlMode" | "authPublicBaseUrl">,
  env: NodeJS.ProcessEnv = process.env,
): EntraConfig | undefined {
  const mode = env.PAPERCLIP_ENTRA_MODE?.trim().toLowerCase();
  if (!mode || mode === "off") return undefined;
  if (mode !== "optional" && mode !== "required") {
    throw new Error("PAPERCLIP_ENTRA_MODE must be off, optional or required.");
  }
  if (config.deploymentMode !== "authenticated" || isCloudManagedInstance(env) || resolveWorkspaceHandoffLocalKey(env)) {
    throw new Error("Entra sign-in requires a self-hosted, authenticated Paperclip instance.");
  }
  const origin = config.authPublicBaseUrl?.replace(/\/$/, "");
  if (config.authBaseUrlMode !== "explicit" || !origin || !URL.canParse(origin)
    || new URL(origin).protocol !== "https:" || new URL(origin).origin !== origin) {
    throw new Error("Set PAPERCLIP_AUTH_PUBLIC_BASE_URL to the explicit HTTPS origin for Entra sign-in.");
  }
  const tenantId = env.PAPERCLIP_ENTRA_TENANT_ID?.trim().toLowerCase() ?? "";
  const clientId = env.PAPERCLIP_ENTRA_CLIENT_ID?.trim().toLowerCase() ?? "";
  const clientSecret = env.PAPERCLIP_ENTRA_CLIENT_SECRET?.trim();
  if (!GUID.test(tenantId) || tenantId === PERSONAL_ACCOUNTS || !GUID.test(clientId) || !clientSecret) {
    throw new Error("Entra requires a single work tenant ID, application client ID and client secret.");
  }
  if (mode === "required" && env.BETTER_AUTH_SECRETS?.trim()) {
    throw new Error("Entra required mode needs a single BETTER_AUTH_SECRET, not a rotating key list.");
  }
  return { mode, tenantId, clientId, clientSecret, issuer: "https://login.microsoftonline.com/" + tenantId + "/v2.0" };
}

// Better Auth keys Microsoft accounts by provider and oid. Never interpret
// links from a different directory as identities in the configured tenant.
export async function checkEntraLinks(db: Db, config: EntraConfig) {
  const [foreign] = await db.select({ id: authAccounts.id }).from(authAccounts)
    .where(and(eq(authAccounts.providerId, "microsoft"), sql`${authAccounts.issuer} is distinct from ${config.issuer}`))
    .limit(1);
  if (foreign) throw new Error("Existing Microsoft links have a different or unknown tenant. Check the Entra configuration.");
  if (config.mode !== "required") return;
  const [admin] = await db.select({ id: authAccounts.id }).from(authAccounts)
    .innerJoin(instanceUserRoles, eq(instanceUserRoles.userId, authAccounts.userId))
    .where(and(eq(authAccounts.providerId, "microsoft"), eq(instanceUserRoles.role, "instance_admin")))
    .limit(1);
  if (!admin) throw new Error("Link an instance administrator in optional mode before requiring Entra.");
}

// A password session (or an in-flight linking request) from optional mode
// must not remain usable after requiring Microsoft sign-in.
export function authSigningSecret(secret: string, entra?: EntraConfig) {
  if (entra?.mode !== "required") return secret;
  return createHmac("sha256", secret).update("paperclip/entra/required/" + entra.tenantId).digest("hex");
}

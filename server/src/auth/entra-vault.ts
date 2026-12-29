import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { companies, type Db } from "@paperclipai/db";
import { createLocalEncryptedCipher } from "../secrets/local-encrypted-provider.js";
import { ENTRA_SIGN_IN_CONSUMER, secretService } from "../services/secrets.js";

export async function readEntraSecret(db: Db, id: string): Promise<string> {
  const vault = secretService(db);
  const entry = await vault.getById(id);
  if (entry?.systemPurpose !== "entra_sso" || entry.provider !== "local_encrypted") {
    throw new Error("Expected a dedicated server-only Entra vault entry.");
  }
  const value = await vault.resolveSystemSecretValue(
    entry.companyId, entry.id, "latest", "entra_sso", ENTRA_SIGN_IN_CONSUMER,
  );
  if (!value.trim()) throw new Error("The Entra vault entry is empty.");
  return value;
}

// Operator-only enrollment. Never promote an existing agent or company secret.
// A replacement receives its own ID so the old credential works until cutover.
export async function storeEntraSecret(db: Db, companyPrefix: string, value: string): Promise<string> {
  const [company] = await db.select({ id: companies.id }).from(companies)
    .where(eq(companies.issuePrefix, companyPrefix)).limit(1);
  if (!company) throw new Error("Unknown vault company.");
  if (!value || /\s/.test(value) || value.length > 4096) throw new Error("Expected one client secret value.");
  // Refuse a missing master key instead of initializing a different vault.
  createLocalEncryptedCipher("read", { readOnly: true });
  const suffix = randomUUID().slice(0, 8);
  const entry = await secretService(db).createSystemSecret(company.id, {
    key: "ENTRA_SSO_" + suffix.toUpperCase(),
    name: "Entra sign-in " + suffix,
    provider: "local_encrypted",
    value,
  }, "entra_sso");
  if (await readEntraSecret(db, entry.id) !== value) throw new Error("Vault verification failed.");
  return entry.id;
}

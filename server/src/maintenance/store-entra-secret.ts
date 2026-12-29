import { closeRegisteredClients, createDb } from "@paperclipai/db";
import { loadConfig } from "../config.js";
import { isCloudManagedInstance } from "../services/cloud-instance.js";
import { storeEntraSecret } from "../auth/entra-vault.js";

async function main() {
  const config = loadConfig();
  const prefix = process.argv[2]?.trim().toUpperCase();
  if (process.stdin.isTTY || !prefix || process.argv.length !== 3) {
    throw new Error("Supply only a company prefix and pipe the secret via standard input.");
  }
  if (isCloudManagedInstance() || config.deploymentMode !== "authenticated" || !config.databaseUrl) {
    throw new Error("Use an authenticated self-hosted instance with a configured database.");
  }
  process.env.PAPERCLIP_SECRETS_MASTER_KEY_FILE ??= config.secretsMasterKeyFilePath;
  const db = createDb(config.databaseUrl, { maxConnections: 2 });
  try {
    let input = "";
    process.stdin.setEncoding("utf8");
    for await (const chunk of process.stdin) {
      input += chunk;
      if (input.length > 4098) throw new Error("Unexpected credential length.");
    }
    const id = await storeEntraSecret(db, prefix, input.replace(/\r?\n$/, ""));
    console.log("PAPERCLIP_ENTRA_VAULT_SECRET_ID=" + id);
  } finally {
    await closeRegisteredClients(config.databaseUrl, { scope: "database" });
  }
}

// Never echo provider errors, SQL arguments or the input value.
main().catch(() => {
  console.error("Entra secret import failed. Check the company prefix, database, existing vault key and piped input.");
  process.exitCode = 1;
});

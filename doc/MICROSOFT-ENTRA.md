# Microsoft sign-in for self-hosted Paperclip

Microsoft sign-in links a work identity to an existing Paperclip user. The user keeps their companies, roles, and task history. The feature defaults to off and uses the existing Better Auth tables. No database migration is needed.

## Register the application

1. In Microsoft Entra ID, register a single-tenant web application for this Paperclip instance. Select **Accounts in this organizational directory only**.
2. Add the **Web** redirect URI `https://paperclip.example.org/api/auth/callback/microsoft`. Replace the example origin with the public HTTPS origin of Paperclip. Use the exact path without a trailing slash.
3. Record the directory (tenant) ID and application (client) ID. Store the client secret **value** in the server's secret store and track its expiration. Keep it out of the repository, user settings and agent configuration.
4. Make sure your users receive an `email` claim that matches their Paperclip email. Add the optional ID token email claim if necessary. Limit assignment to the users or groups that should have access.

Paperclip requests only `openid`, `profile` and `email`. This feature needs no Graph API permissions, refresh tokens or implicit grant. See [Better Auth's Microsoft provider](https://better-auth.com/docs/authentication/microsoft) and [Microsoft's guidance on identity claims](https://learn.microsoft.com/en-us/entra/identity-platform/claims-validation).

If **Assignment required** is enabled, [Microsoft requires admin consent](https://learn.microsoft.com/en-us/entra/identity/enterprise-apps/what-is-access-management) for the application. Review the permission list before granting consent. Assign only the intended users or groups.

## Store the client secret in Paperclip

Use the patched server's import command with the same service account, database, environment and existing vault master key as Paperclip. This requires a configured PostgreSQL connection and the local encrypted provider. The system secret belongs to a company for storage. Choose a permanent company and replace `YOUR_PREFIX` with its issue prefix. Deleting that company can break instance sign-in.

From the installed `@paperclipai/server` package directory, use Bash and paste the Microsoft secret **value** at the hidden prompt. Keep the value out of command arguments, history and environment variables.

```bash
(
  set +x
  unset entra_value
  IFS= read -r -s -p 'Entra client secret: ' entra_value || exit 1
  printf '\n' >&2
  printf '%s' "$entra_value" | node dist/maintenance/store-entra-secret.js YOUR_PREFIX
)
```

The importer reads the new entry back and prints `PAPERCLIP_ENTRA_VAULT_SECRET_ID=<uuid>`. Use this Paperclip UUID in the server configuration. The secret ID shown by Microsoft identifies a different object. The regular Secrets screen cannot manage the server entry, and agents cannot bind it. Secure the master key separately from the database backup and restrict access to the service account.

To rotate, import the replacement, change the reference, restart and confirm sign-in before revoking the previous credential in Entra. The old encrypted record remains in Paperclip. An operator who already uses an external secret manager can inject `PAPERCLIP_ENTRA_CLIENT_SECRET` instead. Configuring both sources prevents startup when Microsoft sign-in is enabled.

## Enable optional sign-in first

Supply these settings to the server process. The placeholders below identify which values to inject.

```dotenv
PAPERCLIP_DEPLOYMENT_MODE=authenticated
PAPERCLIP_AUTH_BASE_URL_MODE=explicit
PAPERCLIP_AUTH_PUBLIC_BASE_URL=https://paperclip.example.org
PAPERCLIP_ENTRA_MODE=optional
PAPERCLIP_ENTRA_TENANT_ID=<directory-guid>
PAPERCLIP_ENTRA_CLIENT_ID=<application-guid>
PAPERCLIP_ENTRA_VAULT_SECRET_ID=<paperclip-secret-uuid>
```

Keep the existing Better Auth secret, deployment exposure and sign-up policy. Restart the server with the patched UI and backend together. Check that `GET /api/health` returns `entraMode` set to `optional`. It exposes only the mode for this feature.

1. Sign in with your existing password. Open **Settings → Profile → Link Microsoft account**. Choose your matching work account. Check for **Microsoft account linked**.
2. In a separate private window, choose **Sign in with Microsoft**. Confirm that your companies, roles, and tasks are unchanged. Verify that an unlinked work account cannot sign in.
3. Repeat for each user who needs access, including an instance administrator. Keep access to the server configuration for recovery.

Microsoft sign-in never provisions users or links accounts on email match alone. Linking requires an authenticated Paperclip session and a matching email. Later sign-ins use the Microsoft object ID within the configured tenant. The server refuses to start with links from a different or unknown tenant. Microsoft tokens are discarded after authentication.

## Require SSO and MFA

1. Configure an [Entra Conditional Access policy requiring MFA](https://learn.microsoft.com/en-us/entra/identity/conditional-access/policy-all-users-mfa-strength) for the Paperclip enterprise application and intended users. Review the policy in report-only mode, then enable it and verify the result in Entra sign-in logs. Report-only mode does not enforce MFA.
2. After everyone has linked successfully, set `PAPERCLIP_ENTRA_MODE=required` and restart. Required mode needs a linked instance admin and a single signing secret. It rejects a rotating `BETTER_AUTH_SECRETS` list. Password sign-in, registration, linking and unlinking are disabled on the server. Sessions from optional mode must sign in again.
3. Test the normal sign-in page, a human invitation and an administrator login. Check that a password login fails and the intended Conditional Access policy applies. Agent API keys and other non-browser credentials are separate from this human sign-in policy.

Required mode enforces Microsoft sign-in. Entra enforces MFA. Optional mode still allows passwords and therefore cannot enforce MFA across all human logins. New users must first have a local account and link it in optional mode. Plan enrollment before switching to required mode.

## Recovery

Restore `PAPERCLIP_ENTRA_MODE=optional` and restart to allow password sign-in and linking again. If the Microsoft configuration is invalid, set the mode to `off` and restart. Existing local credentials and links remain in the database. Returning to a previously used mode can make its unexpired sessions valid again. Revoke sessions separately if needed. Treat a rollback as a change to access policy.

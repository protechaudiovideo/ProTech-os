# Staff sign-in

Use the sign-in method in your invitation. Client share links, paired display devices and scoped service tokens keep their existing authorization rules.

## Google sign-in

Choose **Accept with Google** on your invitation or **Sign in with Google** on the sign-in page. Select the invited Google account and complete any verification Google requests. ProTech OS opens without asking for a separate authenticator code. If an earlier Google sign-in left you on a ProTech OS verification screen, return to the sign-in page and start again.

## Local password sign-in

ProTech OS requires two-step verification when you sign in with a local password. Demo and production keep separate factors and codes.

1. On first sign-in, open the authenticator link on your phone or copy the private setup key into a time-based authenticator. Check the environment and email before saving it.
2. Enter the six-digit code. Save the eight one-time recovery codes somewhere safe offline. Never send a key, password or recovery code to a coworker or support.
3. On later sign-ins use a fresh code. After eight incorrect codes, wait 15 minutes. Sign in again if the 10-minute challenge expires.
4. If you lose your phone, enter your ProTech OS password, choose **Use a recovery code**, and select **Set up a replacement authenticator**. Your previous authenticator remains active until you confirm the replacement. Confirming replaces the old recovery codes and ends other sessions. If you have no remaining codes or authenticator, contact the account owner for identity verification. Resetting your password still requires a second factor.

## Passwords and sessions

Local passwords must be 12–200 characters with at least one punctuation mark or symbol. Choose a different password every 365 days. Existing passwords with no verified change date must be replaced at next password sign-in. Rolling sessions cannot extend the password deadline. Google manages Google passwords.

## Deployment and verification

Keep the encryption key stable. MFA uses DATA_ENCRYPTION_KEY by default, or MFA_ENCRYPTION_KEY if explicitly configured before enrollment. These keys must be 32 bytes encoded as base64. An uncoordinated change makes existing factors unreadable. Each encrypted secret is bound to the user ID. Only one-way hashes of recovery codes are stored.

Migration 0053 adds the local MFA tables and session verification timestamp. Migration 0055 adds `core.sessions.google_verified_at` for Google sign-ins. Sessions with neither verification timestamp cannot authenticate.

Never revert to an old login implementation to recover a user. Test fixes in Preview first. Preview builds whose commit starts with `[staff-auth]` run a synthetic authentication check against the separate preview database inside a transaction and verify rollback. Production builds skip the synthetic user.

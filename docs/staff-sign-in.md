# Staff sign-in

Each interactive sign-in requires an authenticator after Google or a local password. Sign in again after rollout. Demo and production keep separate factors and codes. Client share links, paired display devices and scoped service tokens keep their existing authorization rules.

1. On first sign-in, open the authenticator link on your phone or copy the private setup key into a time-based authenticator. Check the environment and email before saving it.
2. Enter the six-digit code. Save the eight one-time recovery codes somewhere safe offline. Never send a key, password or recovery code to a coworker or support.
3. On later sign-ins use a fresh code. After eight incorrect codes, wait 15 minutes. Sign in again if the 10-minute challenge expires.
4. For a lost phone, sign in with Google or your password, choose **Use a recovery code**, and select **Set up a replacement authenticator**. Your previous authenticator remains active until you confirm the replacement. Confirming replaces the old recovery codes and ends other sessions. If you have no remaining codes or authenticator, escalate to the account owner for identity verification. There is no password-reset shortcut around the second factor.

## Passwords and sessions

Local passwords must be 12–200 characters with at least one punctuation mark or symbol. Choose a different password every 365 days. Existing passwords with no verified change date must be replaced at next password sign-in. Rolling sessions cannot extend the password deadline. Google manages Google passwords. ProTech OS still requires its own authenticator for Google sign-ins.

## Deployment and verification

Keep the encryption key stable. MFA uses DATA_ENCRYPTION_KEY by default, or MFA_ENCRYPTION_KEY if explicitly configured before enrollment. These keys must be 32 bytes encoded as base64. An uncoordinated change makes existing factors unreadable. Each encrypted secret is bound to the user ID. Only one-way hashes of recovery codes are stored.

Migration 0053 adds nullable dates and new tables. A session without a verified MFA timestamp cannot authenticate with the upgraded server. Never revert to an old login implementation to recover a user. Test fixes in Preview first. Preview builds whose commit starts with `[staff-auth]` run a synthetic authentication check against the separate preview database inside a transaction and verify rollback. Production builds skip the synthetic user.

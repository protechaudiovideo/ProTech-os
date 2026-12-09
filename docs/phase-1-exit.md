# Phase 1 exit check

Run 2026-12-09 on the Vercel preview (`claude/phase-1`, Neon database connected, Google sign-in configured).

**Exit check (plan §6):** users with different roles log in on the preview and see only their modules. **Passed.**

| Step | Result |
| --- | --- |
| First admin created through `/setup` with the setup code | "Claude (build agent)" admin account, used for the build's own checks |
| Ben invited as Admin (`contact@protechaudiovideo.com`) | Account waiting. Ben signs in with Google, or an admin issues him a link |
| Test Project Manager signs in | Sees 12 modules: everything except Mission Control and Account Balances |
| Test Technician signs in | Sees 8: Customers, Intake, Inventory, ProTrack, Timeclock, Rack Builder, Origin, KGEAR. No Projects (plan §2 example) |
| Test Virtual Assistant signs in | Sees 9: Customers, Proposals, Sign, Intake, Projects, Inventory, ProTrack, Auto SMS, Timeclock |
| Admin | Sees all 14 modules plus Users, Roles and Bot tokens |
| Technician types `/m/balances` or `/m/projects` | "Page not found" |
| Non-admins call `/api/admin/*` | 403 from the server |
| Google sign-in | Button shows on sign-in and invite pages |

The three test accounts were deactivated after the check.

Automated proof on every push (GitHub Actions): 53 server tests and 14 browser tests, including the same role check on desktop and phone (`tests/e2e/shell.spec.ts`).

![Technician home on the preview](phase-1-technician.png)

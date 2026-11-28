# Admin and SSE work: handover notes

## What changed

| Area | Change |
|---|---|
| Approvals | Only pending proposals can be reviewed. Rejecting needs a reason. A proposal edited after the reviewer opened it is refused. |
| Clash checks | Times are always calculated from the displayed strings. Weekly classes are checked against upcoming approved events. |
| Screens | New `/overview`, `/rooms`, `/timetable` and `/users`. SSE can view them; only Admin can change anything. |
| Privacy | Coordinators receive only public fields of other people's approved events. |
| Sign-in | Signing in no longer creates a profile. An Admin must grant access first. |
| Database rules | Browsers can only read. Every write goes through a Server Action. |
| Calendar and booking form | Sample data removed. The calendar reloads every 60 seconds and on focus. |

Files outside `admin.ts` and `rooms.ts` also changed, so pull before editing them.

## Things that behave differently

- A new user cannot sign in until an Admin adds them.
- Signing out ends that user's sessions on all devices.
- Direct writes from the browser with the Firestore client SDK are refused.
- `npm run seed` needs `SEED_USER_PASSWORD` and `SEED_CONFIRM_PROJECT`, and no longer overwrites profiles.
- Node.js 22.15 or newer is required.

## Before release

Do these in order, on the correct Firebase project.

1. Review and merge the branch.
2. Deploy the app, then the rules and indexes: `firebase deploy --only firestore`.
3. If `npm run seed` was ever run on the live project, change the passwords of the three demo accounts in Firebase Authentication, or disable them. The old password is still in Git history.
4. Run `npm run audit:data` (read-only) and deal with what it lists.
5. In the Firebase console, turn off public sign-up if the college does not need it.

## Adding a user

1. Create the account in Firebase Authentication.
2. Sign in as an Admin, open **Management > Users**, and grant access to that email.

The very first Admin has no one to add them: create the `profiles/<user id>` document in the
Firebase console with `id`, `email`, `full_name`, `role: "admin"`, `is_active: true`, and the
text fields `created_at`, `updated_at`, `created_by`, `updated_by`.

## Testing

`npm test` runs the Server Actions against an in-memory stand-in with a faked login. Still to be
checked on a real Firebase project:

- [ ] Sign in and sign out as Admin, SSE and Coordinator
- [ ] Each list loads without a "missing index" error
- [ ] Two Admins approving clashing proposals at the same moment: only one succeeds
- [ ] Security rules (the Firestore emulator needs a recent Java)

## Known limits

- Rate limits are counted per server instance. Add platform-level limits for public hosting.
- The security headers do not restrict scripts or styles.
- The calendar still loads all visible proposals and classes on each refresh.

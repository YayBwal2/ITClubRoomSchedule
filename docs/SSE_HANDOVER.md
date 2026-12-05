# Admin and SSE work: handover notes

## What changed

| Area | Change |
|---|---|
| Approvals | Only pending proposals can be reviewed. Rejecting needs a reason. A proposal edited after the reviewer opened it is refused. |
| Clash checks | Times are always calculated from the displayed strings. Weekly classes are checked against upcoming approved events. |
| Screens | New `/overview`, `/rooms`, `/timetable` and `/users`. SSE can view them. |
| SSE duties | An SSE is view-only until an Admin ticks a duty on `/users`. **Club requests**: approve or reject. **Class timetable**: add, change, cancel and skip classes. Rooms, users and permanent deletion stay Admin only. This replaces the original "SSE view-only" rule: confirm it with the team. |
| Booking flow | Coordinators see rooms as Free, Unavailable or Requested, without details of others' bookings. A waiting request holds its slot until the club SSE approves or rejects it, or the coordinator cancels. Approval is final: the paper form's Senior Manager sign-off is not in the app. |
| Teacher clashes | One teacher cannot be booked in two rooms at once. Names must be spelt the same. |
| Class times | Classes are not tied to fixed periods: any start and end time can be saved. The room schedule is a timeline (`src/lib/day-timeline.ts`) showing every booking at its own times and offering gaps of 30 minutes or more as Free. The three times in `src/lib/class-periods.ts` are only shortcuts in the class form. Request times go in 5-minute steps. |
| Spreadsheet import | On the Timetable page, **Import from spreadsheet** reads the college's Room KPI workbook (.xlsx, up to 900 KB) on the server with no extra packages (`src/lib/xlsx-read.ts`, `src/lib/timetable-import.ts`). Staff match each sheet's rooms once (on the row or in step 1; Admins can also add a missing room there, using the sheet's seat count), check the classes (finished classes, past dates and unclear dates start unticked; lecturers are TBA), then Import saves each ticked class through `createClassSchedule`, so clashes are refused as usual. Nothing is saved before Import. |
| Privacy | Coordinators receive only public fields of other people's approved events. |
| Sign-in | Signing in no longer creates a profile. An Admin must grant access first. |
| Database rules | Browsers can only read. Every write goes through a Server Action. |
| Calendar and booking form | Sample data removed. They load only the selected day. The calendar reloads every 60 seconds and on focus. |
| Class dates | Weekly classes can have a first and last day and can skip single dates. A one-off class can replace the regular class for a day. |
| Animations | GSAP, only for things that open over a screen: add `data-animate="modal"`, `"notice"` or `"menu"`. Page content does not animate. Off when the device asks for reduced motion. |
| Look | "Colourful timetable": warm paper background, rounded panels and one soft colour for each kind of booking. Colours are named in `src/app/globals.css`; tabs and status labels come from `src/lib/ui.ts`. The schedule has a week strip. Geist font from `src/app/fonts`. Icons come from Phosphor (`@phosphor-icons/react`): use the names ending in `Icon` and add `aria-hidden="true"`. `lucide-react` is still installed but no screen uses it. |
| Layout | Tables become cards below 1024px, where the top menu also collapses. The calendar extends past 6:00 PM when needed. |
| Rate limits | Sign-in, proposal and profile limits are shared by all servers through the `rate_limits` collection. |
| Script policy | `src/proxy.ts` allows only scripts carrying a per-request nonce. |

Files outside `admin.ts` and `rooms.ts` also changed, so pull before editing them.

## Things that behave differently

- A new user cannot sign in until an Admin adds them.
- Existing SSE accounts stay view-only until an Admin gives them a duty. A change takes up to a minute to show on an open screen.
- There are no email or Messenger alerts: people see requests and replies when they open the app.
- Signing out ends that user's sessions on all devices.
- Direct writes from the browser with the Firestore client SDK are refused.
- `npm run seed` needs `SEED_USER_PASSWORD` and `SEED_CONFIRM_PROJECT`, and no longer overwrites profiles.
- Node.js 22.15 or newer is required.
- Every page is rendered per request. `cacheComponents` and `partialPrefetching` were turned off, because they cannot be combined with a script nonce.
- A new third-party script, API or image host must be allowed in `src/proxy.ts`.

## Before release

Do these in order, on the correct Firebase project.

1. Review and merge the branch.
2. Deploy the app, then the rules and indexes: `firebase deploy --only firestore`. This also asks Firestore to delete old `rate_limits` records (a TTL policy); check in the console that it is enabled, as it may require billing.
3. If `npm run seed` was ever run on the live project, change the passwords of the three demo accounts in Firebase Authentication, or disable them. The old password is still in Git history.
4. Run `npm run audit:data` (read-only) and deal with what it lists.
5. In the Firebase console, turn off public sign-up if the college does not need it.

## Adding a user

1. Create the account in Firebase Authentication.
2. Sign in as an Admin, open **Manage > Users**, and grant access to that email.

The very first Admin has no one to add them: create the `profiles/<user id>` document in the
Firebase console with `id`, `email`, `full_name`, `role: "admin"`, `is_active: true`, and the
text fields `created_at`, `updated_at`, `created_by`, `updated_by`.

## Testing

`npm test` runs the Server Actions against an in-memory stand-in with a faked login. Still to be
checked on a real Firebase project:

- [ ] Sign in and sign out as Admin, SSE and Coordinator
- [ ] Give one SSE each duty and check what each can and cannot change
- [ ] As two coordinators, check that a requested slot cannot be requested again
- [ ] Each list loads without a "missing index" error
- [ ] Two Admins approving clashing proposals at the same moment: only one succeeds
- [ ] Security rules (the Firestore emulator needs a recent Java)

## Known limits

- Rate limits allow the request if Firestore cannot be reached. The first sign-in guard is per server and trusts the `x-forwarded-for` header, so use platform-level limits on public hosting.
- Styles still allow inline values, which the calendar needs.
- The Admin approval table and "My bookings" still load their full lists.

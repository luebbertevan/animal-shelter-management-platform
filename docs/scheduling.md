# Scheduling for the Colorado pilot

Open the calendar in the navigation bar or go to `/schedule`. Coordinators
schedule a surgery for an animal currently placed with the selected foster, or
a supply pickup or drop-off for a foster. Both sides see the same Mountain time
even on devices set to another time zone. The form rejects ambiguous or
nonexistent times during daylight saving transitions.

The assigned foster can confirm or request a change. A change request flags the
appointment for follow-up. Use chat to discuss alternatives. Rescheduling
resets confirmation. Changing the participant or animal requires cancelling
and creating a new appointment. A placement change never transfers an existing
appointment to another foster. Coordinators should review outstanding
appointments when changing placements.

The agenda refreshes every 30 seconds while open and after a change.
Cancelled appointments remain visible. A revision check prevents an outdated
response from confirming a rescheduled appointment. There are no automatic
external reminders in this increment.

## Verification

Run `bun test`, `bun run lint` and `bun run build` from `foster-app/`.
The [pilot workflow](../.github/workflows/pilot.yml) runs these checks and
two complementary tests without using a hosted project.

- [Database fixture](../supabase/tests/appointments.sql) creates minimal
  organization, profile, animal and identity tables/functions in an empty
  disposable PostgreSQL database, exercises the migration as an authenticated
  role, then rolls back. It does not validate the full migration history.
- [Chromium walkthrough](../foster-app/e2e/schedule.cjs) exercises the built
  app with synthetic API responses. It checks role actions and horizontal
  overflow at 320, 390, 768 and 1280 pixels.

Before deploying, verify the new migration and the app together on an isolated
Supabase instance with representative profile and animal policies. Test account
changes, network interruptions and concurrent edits. Never use the fixture
script against an existing project.

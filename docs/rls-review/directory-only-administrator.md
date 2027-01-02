# Directory-only administrator (pilot candidate)

The approved role model is unchanged: therapist sees assigned/explicitly
shared clinical records; clinical administrator (admin) sees all clinical
records and the directory; the non-clinical administrator (system_admin)
sees the user directory only.

The existing verified Auth path now accepts system_admin only if confirmed
Auth app_metadata and the active profile agree. App mounts the existing
UsersPage in a directory-only shell, not ClinicalApp, and redirects all other
paths to /users. Clinical patient cloud operations, intake calls, local patient
journal and media scope deny this role. The directory displays each actual
role and a load error; stale responses after account/role changes are rejected.
It remains read-only for both administrator roles. No password fields are
selected. Synthetic-mode UI remains separate.

Verification: synthetic Auth and profile mocks exercise five direct clinical
URLs, both languages (RTL), clinical functions, directory mutation refusal
and an in-flight directory response during a role change. The existing 89
isolated PostgreSQL RLS assertions already cover database role policies.
These UI/API mocks do not prove the live Supabase gateway or real mobile
device behavior. Do not deploy separately from the reviewed RLS/Auth rollout.

Still required: review a trusted server-side, audited workflow for user
creation, deactivation and role changes, including protection against loss
of the last clinical administrator; verified private backup and restore;
resolve missing ownership explicitly; owner approval for a coordinated live
pilot migration and release. No hosted DB actions or clinical data changes
were performed here.

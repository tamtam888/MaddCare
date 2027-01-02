-- REVIEW ONLY: execute in isolated synthetic PostgreSQL, never in the live pilot.
-- A future dedicated backend database role must receive narrowly scoped grants
-- after approval. Do not expose this schema to PostgREST or browser clients.
CREATE SCHEMA mc_handoff_private;
REVOKE ALL ON SCHEMA mc_handoff_private FROM PUBLIC;
CREATE TABLE mc_handoff_private.codes (
  digest text PRIMARY KEY CHECK (digest ~ '^[0-9a-f]{64}$'),
  user_id text NOT NULL,
  therapist_id text NOT NULL CHECK (therapist_id ~ '^[0-9]{9}$'),
  patient_id text NOT NULL CHECK (patient_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  mode text NOT NULL CHECK (mode IN ('intake', 'progress', 'exercise')),
  lang text NOT NULL CHECK (lang IN ('he', 'en')),
  expires_at_ms bigint NOT NULL
);
REVOKE ALL ON mc_handoff_private.codes FROM PUBLIC;
CREATE INDEX ON mc_handoff_private.codes (expires_at_ms);

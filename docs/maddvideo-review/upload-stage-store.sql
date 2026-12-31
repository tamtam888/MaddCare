-- REVIEW ONLY. Synthetic isolated PostgreSQL; never apply to the live pilot.
DO $$
BEGIN
  IF current_setting('medicalcare.review_synthetic', true) IS DISTINCT FROM '1' THEN
    RAISE EXCEPTION 'Synthetic review database required';
  END IF;
END $$;
CREATE SCHEMA mc_media_stage_private;
REVOKE ALL ON SCHEMA mc_media_stage_private FROM PUBLIC;
CREATE TABLE mc_media_stage_private.uploads (
  upload_id uuid PRIMARY KEY,
  user_id uuid NOT NULL,
  patient_id text NOT NULL CHECK (patient_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  operation_id uuid NOT NULL,
  fingerprint text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
  digest text NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
  file_path text NOT NULL UNIQUE,
  content_type text NOT NULL,
  media_type text NOT NULL,
  original_name text NOT NULL CHECK (char_length(original_name) BETWEEN 1 AND 120),
  size_bytes integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 33554432),
  reserved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  published_at timestamptz,
  UNIQUE (user_id, patient_id, operation_id),
  CHECK ((media_type, content_type) IN (
    ('image','image/jpeg'), ('image','image/png'), ('image','image/webp'),
    ('video','video/webm'), ('video','video/mp4'), ('video','video/quicktime'),
    ('audio','audio/webm'), ('audio','audio/ogg'), ('audio','audio/mp4'),
    ('audio','audio/wav'), ('audio','audio/mpeg')
  )),
  CHECK (file_path = patient_id || '/' || upload_id::text || '.' ||
    CASE content_type
      WHEN 'image/jpeg' THEN 'jpg' WHEN 'image/png' THEN 'png' WHEN 'image/webp' THEN 'webp'
      WHEN 'video/webm' THEN 'webm' WHEN 'video/mp4' THEN 'mp4' WHEN 'video/quicktime' THEN 'mov'
      WHEN 'audio/webm' THEN 'webm' WHEN 'audio/ogg' THEN 'ogg' WHEN 'audio/mp4' THEN 'm4a'
      WHEN 'audio/wav' THEN 'wav' WHEN 'audio/mpeg' THEN 'mp3'
    END)
);
REVOKE ALL ON mc_media_stage_private.uploads FROM PUBLIC;
CREATE INDEX ON mc_media_stage_private.uploads (patient_id, published_at DESC, upload_id);
-- The isolated catalog sees only published uploads, never pending objects.
CREATE VIEW mc_media_stage_private.published_media AS
  SELECT upload_id AS id, patient_id, file_path, media_type, original_name, published_at AS created_at
  FROM mc_media_stage_private.uploads WHERE published_at IS NOT NULL;
REVOKE ALL ON mc_media_stage_private.published_media FROM PUBLIC;

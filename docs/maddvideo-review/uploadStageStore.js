// REVIEW ONLY. Use the same authoritative private DB for all instances.
// Adapter queries run as a dedicated server role; no browser/anon access.
// Storage is separate: call publish ONLY after putNew has verified durable bytes.
export function createUploadStageStore(db) {
  return {
    async reserve(row) {
      // A unique constraint arbitrates concurrent reservations; no overwrite.
      const inserted = await db.query(
        `INSERT INTO mc_media_stage_private.uploads
          (upload_id,user_id,patient_id,operation_id,fingerprint,digest,file_path,content_type,media_type,original_name,size_bytes)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
         ON CONFLICT (user_id,patient_id,operation_id) DO NOTHING
         RETURNING upload_id AS "uploadId"`,
        [row.uploadId,row.userId,row.patientId,row.operationId,row.fingerprint,row.digest,row.path,row.contentType,row.mediaType,row.originalName,row.size],
      );
      if (inserted.rows.length === 1) return { state: "new", uploadId: inserted.rows[0].uploadId };
      // Independent statement at READ COMMITTED sees the winning reservation.
      // Never reveal its identifier unless the verified binding matches.
      const existing = await db.query(
        `SELECT fingerprint,digest,content_type,media_type,original_name,size_bytes,
          upload_id AS "mediaId",published_at
         FROM mc_media_stage_private.uploads
         WHERE user_id=$1 AND patient_id=$2 AND operation_id=$3`,
        [row.userId,row.patientId,row.operationId],
      );
      const previous = existing.rows[0];
      if (!previous || previous.fingerprint !== row.fingerprint || previous.digest !== row.digest ||
          previous.content_type !== row.contentType || previous.media_type !== row.mediaType ||
          previous.original_name !== row.originalName || previous.size_bytes !== row.size) return { state: "conflict" };
      return previous.published_at ? { state: "published", mediaId: previous.mediaId } : { state: "pending" };
    },
    async publish(row) {
      // Visibility transition is one atomic SQL update with an exact binding.
      const result = await db.query(
        `UPDATE mc_media_stage_private.uploads SET published_at=clock_timestamp()
         WHERE user_id=$1 AND patient_id=$2 AND operation_id=$3 AND fingerprint=$4
           AND upload_id=$5 AND file_path=$6 AND digest=$7 AND published_at IS NULL
         RETURNING upload_id AS "mediaId"`,
        [row.userId,row.patientId,row.operationId,row.fingerprint,row.uploadId,row.path,row.digest],
      );
      return result.rows.length === 1 ? { state: "published", mediaId: result.rows[0].mediaId } : { state: "conflict" };
    },
  };
}

// Only the private view used by the isolated candidate. No legacy catalog
// migration or deletion. Production integration must preserve existing media.
export function createStagedMediaCatalog(db) {
  const normalize = row => row ? { ...row,
    created_at: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
  } : null;
  return {
    async list(patientId, offset, limit) {
      const result = await db.query(
        `SELECT id,patient_id,file_path,media_type,original_name,created_at
         FROM mc_media_stage_private.published_media WHERE patient_id=$1
         ORDER BY created_at DESC,id DESC LIMIT $2 OFFSET $3`, [patientId,limit+1,offset],
      );
      return result.rows.map(normalize);
    },
    async find(patientId, mediaId) {
      const result = await db.query(
        `SELECT id,patient_id,file_path,media_type,original_name,created_at
         FROM mc_media_stage_private.published_media WHERE patient_id=$1 AND id=$2`, [patientId,mediaId],
      );
      return normalize(result.rows[0]);
    },
  };
}

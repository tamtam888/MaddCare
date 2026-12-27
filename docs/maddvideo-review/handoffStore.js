// Private server database adapter, no service-role data API or browser access.
// Each query must be sent to the same authoritative PostgreSQL database.
export function createHandoffStore(db) {
  return {
    async insert(record) {
      const result = await db.query(
        `INSERT INTO mc_handoff_private.codes
          (digest, user_id, therapist_id, patient_id, mode, lang, expires_at_ms)
         SELECT $1, $2, $3, $4, $5, $6, $7
         WHERE $7::bigint > extract(epoch from clock_timestamp()) * 1000
           AND $7::bigint <= extract(epoch from clock_timestamp()) * 1000 + 60000
         ON CONFLICT (digest) DO NOTHING RETURNING digest`,
        [record.digest, record.userId, record.therapistId, record.patientId, record.mode, record.lang, record.expiresAt],
      );
      return result.rows.length === 1;
    },
    async find(digest) {
      const result = await db.query(
        `SELECT user_id AS "userId", therapist_id AS "therapistId",
           patient_id AS "patientId", mode, lang, expires_at_ms AS "expiresAt"
         FROM mc_handoff_private.codes
         WHERE digest = $1 AND expires_at_ms > extract(epoch from clock_timestamp()) * 1000`, [digest],
      );
      const row = result.rows[0];
      return row ? { ...row, expiresAt: Number(row.expiresAt) } : null;
    },
    async consume(digest, record) {
      const result = await db.query(
        `DELETE FROM mc_handoff_private.codes
         WHERE digest = $1 AND user_id = $2 AND therapist_id = $3
           AND patient_id = $4 AND mode = $5 AND lang = $6 AND expires_at_ms = $7
           AND expires_at_ms > extract(epoch from clock_timestamp()) * 1000
         RETURNING digest`,
        [digest, record.userId, record.therapistId, record.patientId, record.mode, record.lang, record.expiresAt],
      );
      return result.rows.length === 1;
    },
    async purgeExpired() {
      await db.query("DELETE FROM mc_handoff_private.codes WHERE expires_at_ms <= extract(epoch from clock_timestamp()) * 1000");
    },
  };
}

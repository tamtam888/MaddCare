// No patient or account identifiers in filenames. Separate sessions never
// overwrite each other's files.
export function backupFolderFilename(day, sessionId) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !/^[a-zA-Z0-9-]+$/.test(sessionId)) {
    throw new Error("Invalid backup filename");
  }
  return `MaddCare-backup-${day}-${sessionId}.encrypted.json`;
}

export async function writeVerifiedBackupFile(directory, filename, envelope, isAllowed = () => true) {
  const guard = () => {
    if (!isAllowed()) throw new Error("Backup session changed");
  };
  guard();
  if (await directory.queryPermission({ mode: "readwrite" }) !== "granted") {
    throw new Error("Backup folder permission is unavailable");
  }
  guard();
  const contents = JSON.stringify(envelope);
  const handle = await directory.getFileHandle(filename, { create: true });
  guard();
  const writer = await handle.createWritable();
  try {
    guard();
    await writer.write(contents);
    guard();
    await writer.close();
  } catch (error) {
    await writer.abort().catch(() => {});
    throw error;
  }
  guard();
  const file = await handle.getFile();
  if (await file.text() !== contents) throw new Error("Written backup failed read-back verification");
  guard();
}

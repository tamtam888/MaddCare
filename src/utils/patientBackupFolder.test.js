import { describe, expect, it, vi } from "vitest";
import { backupFolderFilename, writeVerifiedBackupFile } from "./patientBackupFolder.js";
const envelope = { format: "maddcare-encrypted-backup", ciphertext: "synthetic" };
function fixture() {
  let contents = "";
  const writer = {
    write: vi.fn(async value => { contents = value; }),
    close: vi.fn(async () => {}),
    abort: vi.fn(async () => {}),
  };
  const handle = {
    createWritable: vi.fn(async () => writer),
    getFile: vi.fn(async () => ({ text: async () => contents })),
  };
  const directory = {
    queryPermission: vi.fn(async () => "granted"),
    getFileHandle: vi.fn(async () => handle),
  };
  return { directory, writer, handle };
}
describe("encrypted folder backup", () => {
  it("uses a safe day and session filename", () => {
    expect(backupFolderFilename("2026-12-06", "session-123")).toBe("MaddCare-backup-2026-12-06-session-123.encrypted.json");
    expect(() => backupFolderFilename("2026-12-06", "../outside")).toThrow();
  });
  it("writes, closes and verifies the encrypted contents", async () => {
    const { directory, writer, handle } = fixture();
    await writeVerifiedBackupFile(directory, "test.encrypted.json", envelope);
    expect(writer.write).toHaveBeenCalledWith(JSON.stringify(envelope));
    expect(writer.close).toHaveBeenCalledTimes(1);
    expect(handle.getFile).toHaveBeenCalledTimes(1);
  });
  it("does not write without permission", async () => {
    const { directory, writer } = fixture();
    directory.queryPermission.mockResolvedValueOnce("denied");
    await expect(writeVerifiedBackupFile(directory, "test.encrypted.json", envelope)).rejects.toThrow();
    expect(writer.write).not.toHaveBeenCalled();
    expect(directory.getFileHandle).not.toHaveBeenCalled();
  });
  it("aborts if the account changes during writing", async () => {
    const { directory, writer } = fixture();
    let allowed = true;
    writer.write.mockImplementationOnce(async () => { allowed = false; });
    await expect(writeVerifiedBackupFile(directory, "test.encrypted.json", envelope, () => allowed)).rejects.toThrow();
    expect(writer.abort).toHaveBeenCalledTimes(1);
    expect(writer.close).not.toHaveBeenCalled();
  });
  it("rejects a corrupted read-back", async () => {
    const { directory, handle } = fixture();
    handle.getFile.mockResolvedValueOnce({ text: async () => "damaged" });
    await expect(writeVerifiedBackupFile(directory, "test.encrypted.json", envelope)).rejects.toThrow("read-back");
  });
});
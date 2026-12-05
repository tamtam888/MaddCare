import { useState } from "react";
import { useLanguage } from "../i18n/LanguageContext";
import { encryptPatientBackup, decryptPatientBackup, downloadEncryptedPatientBackup } from "../utils/encryptedPatientBackup.js";

export default function PatientBackupPanel({ readDailyBackup, restoreDailyBackup, status, folderBackup }) {
  const { lang } = useLanguage();
  const he = lang === "he";
  const [passphrase, setPassphrase] = useState("");
  const [confirmPhrase, setConfirmPhrase] = useState("");
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);

  async function run(operation) {
    setBusy(true);
    setMessage("");
    setFailed(false);
    try {
      if (operation === "folder") {
        await folderBackup.configure(passphrase);
        return;
      }
      if (operation === "export") {
        const backup = await readDailyBackup();
        const encrypted = await encryptPatientBackup(backup, passphrase);
        // Verify the archive can be opened before offering it to the user.
        await decryptPatientBackup(encrypted, passphrase);
        downloadEncryptedPatientBackup(encrypted, backup.current.day);
        setMessage(he ? "קובץ מוצפן הופק. יש לוודא שהוא נשמר בתיקיית הגיבוי שלך." : "Encrypted file created. Confirm it was saved to your backup folder.");
      } else {
        const envelope = JSON.parse(await file.text());
        const backup = await decryptPatientBackup(envelope, passphrase);
        if (operation === "restore") {
          const preview = await restoreDailyBackup(backup, true);
          const prompt = he
            ? `יוספו ${preview.added} רשומות חסרות. ${preview.skipped} רשומות קיימות לא ישתנו. השחזור מקומי בלבד ודורש בדיקה לפני סנכרון. להמשיך?`
            : `Add ${preview.added} missing records? ${preview.skipped} existing records will stay unchanged. Recovery is local only and requires review before synchronization.`;
          if (!window.confirm(prompt)) return;
          const result = await restoreDailyBackup(backup, false);
          setMessage(he
            ? `שחזור מקומי הושלם: ${result.added} נוספו, ${result.skipped} נשארו ללא שינוי. לא נשלח מידע לענן.`
            : `Local recovery complete: ${result.added} added, ${result.skipped} unchanged. No data sent to the cloud.`);
          return;
        }
        setMessage(he
          ? `הקובץ תקין: ${backup.current.day}, ${backup.current.patients.length} רשומות. לא שונו נתונים במערכת.`
          : `Archive verified: ${backup.current.day}, ${backup.current.patients.length} records. No system data was changed.`);
      }
    } catch {
      setFailed(true);
      setMessage(he ? "הפעולה נכשלה. יש לבדוק את הסיסמה, תקינות הקובץ וזמינות הגיבוי." : "Operation failed. Check the passphrase, archive integrity and backup availability.");
    } finally {
      setPassphrase("");
      setConfirmPhrase("");
      setBusy(false);
    }
  }

  return (
    <div className="settings-card">
      <div className="settings-card-header">
        <h2 className="settings-card-title">{he ? "גיבוי מקומי מוצפן" : "Encrypted local backup"}</h2>
      </div>
      <div className="settings-card-body">
        <p>{he ? "גיבוי יומי נשמר בדפדפן ללא תלות באינטרנט. יצירת קובץ נפרד דורשת סיסמת גיבוי. אין שליחה למייל." : "Daily checkpoints are stored in this browser without internet. A separate file requires a backup passphrase. Email delivery is off."}</p>
        <p>{status === "ready" ? (he ? "גיבוי מקומי זמין" : "Local checkpoint available") :
          status === "error" ? (he ? "הגיבוי היומי נכשל" : "Daily checkpoint failed") :
          (he ? "טרם אומת גיבוי יומי" : "Daily checkpoint not yet verified")}</p>
        <label>
          {he ? "סיסמת גיבוי (לפחות 16 תווים)" : "Backup passphrase (at least 16 characters)"}
          <input type="password" autoComplete="off" value={passphrase} disabled={busy} onChange={e => setPassphrase(e.target.value)} />
        </label>
        <label>
          {he ? "אימות סיסמה ליצירת קובץ" : "Confirm passphrase for export"}
          <input type="password" autoComplete="off" value={confirmPhrase} disabled={busy} onChange={e => setConfirmPhrase(e.target.value)} />
        </label>
        <p>{he ? "אין אפשרות לשחזר סיסמת גיבוי שאבדה. יש לשמור אותה בנפרד מהקובץ." : "A lost backup passphrase cannot be recovered. Store it separately from the file."}</p>
        <button type="button" className="primary-button" disabled={busy || status !== "ready" || !readDailyBackup || passphrase.length < 16 || passphrase !== confirmPhrase}
          onClick={() => run("export")}>{he ? "הפקת קובץ גיבוי מוצפן" : "Create encrypted backup file"}</button>
        {folderBackup && (
          <div className="settings-note-row">
            <h3>{he ? "גיבוי אוטומטי לתיקייה" : "Automatic folder backup"}</h3>
            <p>{he ? "בחרי תיקייה מקומית או תיקיית רשת נגישה. הגיבוי מתעדכן בזמן העבודה בלבד. לאחר פתיחה מחדש יש לבחור תיקייה ולהזין סיסמה מחדש." : "Choose a local or accessible network folder. Backups update while the app is open. Choose the folder and unlock again after reopening."}</p>
            <button type="button" className="primary-button"
              disabled={busy || !folderBackup.supported || folderBackup.active || status !== "ready" || passphrase.length < 16 || passphrase !== confirmPhrase}
              onClick={() => run("folder")}>{he ? "בחירת תיקייה והפעלת גיבוי" : "Choose folder and enable backup"}</button>
            {folderBackup.active && <>
              <button type="button" disabled={folderBackup.status === "saving"} onClick={folderBackup.refresh}>{he ? "גיבוי עכשיו" : "Back up now"}</button>
              <button type="button" onClick={folderBackup.stop}>{he ? "הפסקת גיבוי לתיקייה" : "Stop folder backup"}</button>
            </>}
            {!folderBackup.supported && <p>{he ? "בחירת תיקייה אינה זמינה בדפדפן. ניתן להפיק קובץ ידנית." : "Folder access is unavailable. Manual export remains available."}</p>}
            <p role={folderBackup.status === "error" ? "alert" : "status"}>
              {folderBackup.status === "error" ? (he ? "הגיבוי לתיקייה לא אומת. בדקי הרשאות וחיבור לתיקייה." : "Folder backup not verified. Check folder access and connectivity.") :
                folderBackup.status === "saving" ? (he ? "שומר גיבוי מוצפן..." : "Saving encrypted backup...") :
                folderBackup.status === "ready" ? (he ? "קובץ הגיבוי נכתב ואומת" : "Backup file written and verified") :
                (he ? "גיבוי אוטומטי לתיקייה כבוי" : "Automatic folder backup off")}
            </p>
            {folderBackup.lastSavedAt && <p>{he ? "גיבוי אחרון שאומת: " : "Last verified backup: "}{new Date(folderBackup.lastSavedAt).toLocaleString()}</p>}
          </div>
        )}
        <label>
          {he ? "בחירת קובץ לבדיקת שחזור" : "Select archive to verify recovery"}
          <input type="file" accept=".json,application/json" disabled={busy} onChange={e => setFile(e.target.files?.[0] ?? null)} />
        </label>
        <button type="button" className="primary-button" disabled={busy || !file || passphrase.length < 16}
          onClick={() => run("verify")}>{he ? "בדיקת קובץ ללא שינוי נתונים" : "Verify archive without changing data"}</button>
        <button type="button" className="primary-button" disabled={busy || !file || !restoreDailyBackup || passphrase.length < 16}
          onClick={() => run("restore")}>{he ? "שחזור רשומות חסרות בלבד" : "Recover missing records only"}</button>
        <p>{he ? "שחזור אינו מחליף רשומות קיימות. קבצים ישנים ללא זיהוי חשבון ניתנים לבדיקה בלבד." : "Recovery never replaces existing records. Older archives without an account scope can only be verified."}</p>
        {message && <p role={failed ? "alert" : "status"}>{message}</p>}
      </div>
    </div>
  );
}

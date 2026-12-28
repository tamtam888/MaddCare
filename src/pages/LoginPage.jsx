import { INVITE_PROOF_PATH, inviteProofEnabled, ROLE_SIGNOUT_PATH, roleSignoutEnabled } from "../lib/pilotInviteAcceptance";
import { useMemo, useState } from "react";
import { Eye, EyeOff } from "lucide-react";
import { signInPilot, syntheticAuth } from "../lib/pilotSession.js";
import { verifyTherapistCredentials } from "../therapists/therapistsStore";
import { useLanguage } from "../i18n/LanguageContext";
import "./LoginPage.css";


const LOGGED_IN_KEY = "mc_logged_in";
const ROLE_KEY = "mc_role";
const THERAPIST_ID_KEY = "mc_therapistId";
const DISPLAY_NAME_KEY = "mc_therapistName";

function normalize(value) {
  return String(value ?? "").trim();
}

function digitsOnly(value) {
  return normalize(value).replace(/\D/g, "");
}

export default function LoginPage() {
  const { t, lang, dir, setLang } = useLanguage();

  const [fullName, setFullName] = useState("");
  const [idNumber, setIdNumber] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [showPassword, setShowPassword] = useState(false);

  const canSubmit = useMemo(() => {
    return normalize(fullName).length > 0 && normalize(idNumber).length > 0 && !submitting;
  }, [fullName, idNumber, submitting]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError("");

    const username = normalize(fullName);
    const password = idNumber;

    if (!username || !password) {
      setError("loginMissingCredentials");
      return;
    }

    setSubmitting(true);

    try {
      if (!syntheticAuth) {
        if (!await signInPilot(username, password)) {
          setError("loginInvalidCredentials");
          return;
        }
        window.location.replace("/dashboard");
        return;
      }
      // Synthetic fixture login only; never used by the normal pilot build.
      // All logins — including admin — go through the Supabase RPC.
      // The role (therapist / admin) is determined from the returned DB record.
      const match = await verifyTherapistCredentials(username, password);

      if (!match) {
        setError("loginInvalidCredentials");
        return;
      }

      if (match?.active === false) {
        setError("loginInactiveAccount");
        return;
      }

      const resolvedRole = normalize(match.role).toLowerCase() === "admin" ? "admin" : "therapist";

      try {
        localStorage.setItem(LOGGED_IN_KEY, "1");
        localStorage.setItem(ROLE_KEY, resolvedRole);
        localStorage.setItem(THERAPIST_ID_KEY, digitsOnly(match.idNumber || match.id));
        localStorage.setItem(DISPLAY_NAME_KEY, normalize(match.fullName));
      } catch { /* Preserve login fallback. */ }

      window.location.replace("/dashboard");
    } catch (err) {
      if (import.meta.env.DEV) console.error("Login failed:", err);
      setError("loginFailed");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="login-page" dir={dir}>
      <div className="login-card">
        <div className="login-lang-toggle">
          <button
            type="button"
            className={`login-lang-btn${lang === 'en' ? ' active' : ''}`}
            onClick={() => setLang('en')}
            aria-pressed={lang === 'en'}
          >
            English
          </button>
          <span className="login-lang-sep" aria-hidden="true">|</span>
          <button
            type="button"
            className={`login-lang-btn${lang === 'he' ? ' active' : ''}`}
            onClick={() => setLang('he')}
            aria-pressed={lang === 'he'}
          >
            עברית
          </button>
        </div>

        <div className="login-logo-wrap" aria-hidden="true">
          <div className="login-logo-ring">
            <img src="/icon.png" alt="MedicalCare" className="login-logo" />
          </div>
        </div>

        <h1 className="login-title">MedicalCare</h1>
        <div className="login-subtitle">{t('therapistLogin')}</div>

        <form className="login-form" onSubmit={handleSubmit}>
          <div className="login-field">
            <label className="login-label" htmlFor="login_full_name">
              {t(syntheticAuth ? 'loginUsername' : 'loginEmail')}
            </label>
            <input
              id="login_full_name"
              className="login-input"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder={t(syntheticAuth ? 'loginUsername' : 'loginEmail')}
              autoComplete="username"
              type={syntheticAuth ? "text" : "email"}
            />
          </div>

          <div className="login-field">
            <label className="login-label" htmlFor="login_id_number">
              {t('loginPassword')}
            </label>
            <div className="login-password-wrap">
              <input
                id="login_id_number"
                className="login-input"
                value={idNumber}
                onChange={(e) => setIdNumber(e.target.value)}
                placeholder={t('loginPassword')}
                type={showPassword ? "text" : "password"}
                autoComplete="current-password"
              />
              <button
                type="button"
                className="login-password-toggle"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={t(showPassword ? "loginHidePassword" : "loginShowPassword")}
                aria-controls="login_id_number"
              >
                {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
              </button>
            </div>
          </div>

          {error ? <div className="login-error" role="alert">{t(error)}</div> : null}

          <button type="submit" className="login-submit" disabled={!canSubmit}>
            {submitting ? t('signingIn') : t('signIn')}
          </button>
        </form>
        {roleSignoutEnabled(syntheticAuth)&&<div className="login-form"><a href={ROLE_SIGNOUT_PATH}>{lang==="he"?"אימות והתנתקות לאחר שינוי הרשאה":"Verify and sign out after a role change"}</a></div>}
        {inviteProofEnabled(syntheticAuth)&&<div className="login-form"><a href={INVITE_PROOF_PATH}>{lang==="he"?"אימות התחברות לחשבון חדש":"Verify sign-in for a new account"}</a></div>}
      </div>
    </div>
  );
}

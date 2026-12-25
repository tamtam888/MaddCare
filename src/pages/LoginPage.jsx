import { useLanguage } from "../i18n/LanguageContext";
import "./LoginPage.css";

export default function LoginPage() {
  const { lang, dir, setLang } = useLanguage();
  const he = lang === "he";
  function enterDemo() {
    // This component exists in the dedicated offline demo branch only.
    localStorage.setItem("mc_role", "therapist");
    localStorage.setItem("mc_therapistId", "demo-therapist");
    localStorage.setItem("mc_therapistName", "Demo therapist");
    localStorage.setItem("mc_demo_mode", "true");
    localStorage.setItem("mc_logged_in", "1");
    window.location.replace("/dashboard");
  }
  return (
    <div className="login-page" dir={dir}>
      <div className="login-card">
        <div className="login-lang-toggle">
          <button type="button" className="login-lang-btn" onClick={() => setLang("en")} aria-pressed={!he}>English</button>
          <button type="button" className="login-lang-btn" onClick={() => setLang("he")} aria-pressed={he}>עברית</button>
        </div>
        <h1 className="login-title">MedicalCare</h1>
        <p>{he ? "סביבת דמו מקומית עם מטופלים פיקטיביים בלבד. אין להשתמש בפרטים אמיתיים. אין חיבור לענן, למיקרופון או ל-AI חיצוני." : "Local demo with fictional patients only. Never enter real information. Cloud, microphone and external AI are disabled."}</p>
        <button type="button" className="login-submit demo-enter" onClick={enterDemo}>{he ? "כניסה לדמו" : "Enter demo"}</button>
      </div>
    </div>
  );
}

import { useEffect, useRef, useState } from "react";
import { useLanguage } from "../i18n/LanguageContext";
import { createInviteAcceptance, readInviteHash, passwordIsValid } from "../lib/pilotInviteAcceptance";
import "./LoginPage.css";

export default function InviteAcceptancePage({enabled=false, createController=createInviteAcceptance}) {
  const {lang,dir,setLang}=useLanguage();
  const he=lang==="he";
  const token=useRef(enabled ? readInviteHash(window.location) : null);
  const controller=useRef(null);
  const mounted=useRef(false);
  const work=useRef(false);
  const [state,setState]=useState(()=>!enabled?"disabled":token.current?"ready":"invalid");
  const [password,setPassword]=useState("");
  const [repeat,setRepeat]=useState("");
  useEffect(()=>{
    mounted.current=true;
    // Remove both accepted and unsupported callback credentials from history.
    if (window.location.search || window.location.hash) {
      try { window.history.replaceState(window.history.state,"",window.location.pathname); }
      catch { token.current=null; setState("invalid"); }
    }
    return ()=>{ mounted.current=false; void controller.current?.close(); };
  },[]);
  const verify=async()=>{
    if (state!=="ready" || work.current || !token.current) return;
    work.current=true;
    const hash=token.current; token.current=null;
    setState("verifying");
    try {
      controller.current=createController();
      const result=await controller.current.begin(hash);
      if (mounted.current) setState(result==="verified"?"password":"invalid");
    } catch { if (mounted.current) setState("invalid"); }
    finally { work.current=false; }
  };
  const save=async event=>{
    event.preventDefault();
    if (work.current || state!=="password" || !passwordIsValid(password,repeat)) return;
    work.current=true;setState("saving");
    const first=password,second=repeat;
    setPassword("");setRepeat("");
    try {
      const result=await controller.current.setPassword(first,second);
      if (mounted.current) setState(result==="password_saved_pending_activation"?"saved":"uncertain");
    } catch { if (mounted.current) setState("uncertain"); }
    finally { work.current=false; }
  };
  const words={
    disabled:he?"קבלת הזמנות עדיין אינה זמינה בפיילוט.":"Invitation acceptance is not enabled for this pilot.",
    invalid:he?"לא ניתן לאמת את ההזמנה. פנו למנהל המערכת לבדיקה.":"The invitation could not be verified. Contact your administrator.",
    uncertain:he?"לא ניתן לאשר שהסיסמה נשמרה. פנו למנהל המערכת לבדיקה לפני ניסיון נוסף.":"Password saving could not be confirmed. Contact your administrator before retrying.",
    saved:he?"הסיסמה נשמרה. החשבון עדיין ממתין להפעלה על ידי מנהל המערכת.":"Password saved. Your account still requires administrator activation.",
  };
  return <div className="login-page" dir={dir}>
    <div className="login-card">
      <div className="login-lang-toggle">
        <button type="button" className={`login-lang-btn${!he?" active":""}`} aria-pressed={!he} onClick={()=>setLang("en")}>English</button>
        <span className="login-lang-sep" aria-hidden="true">|</span>
        <button type="button" className={`login-lang-btn${he?" active":""}`} aria-pressed={he} onClick={()=>setLang("he")}>עברית</button>
      </div>
      <h1 className="login-title">MedicalCare</h1>
      <p className="login-subtitle">{he?"קבלת הזמנה והגדרת סיסמה":"Accept invitation and set password"}</p>
      {state==="ready" || state==="verifying" ? <div className="login-form">
        <p>{he?"אימות ההזמנה הוא פעולה חד-פעמית. החשבון לא יופעל באופן אוטומטי.":"Verify your invitation once. This does not activate your account."}</p>
        <button className="login-submit" type="button" disabled={state==="verifying"} onClick={verify}>{state==="verifying"?(he?"מאמת...":"Verifying..."):(he?"אימות ההזמנה":"Verify invitation")}</button>
      </div>:null}
      {state==="password" || state==="saving" ? <form className="login-form" onSubmit={save}>
        <p>{he?"בחרו סיסמה ייחודית באורך 12 תווים לפחות, עד 72 בתים.":"Choose a unique password with at least 12 characters, up to 72 bytes."}</p>
        <div className="login-field">
          <label className="login-label" htmlFor="invite-password">{he?"סיסמה חדשה":"New password"}</label>
          <input className="login-input" id="invite-password" type="password" autoComplete="new-password" value={password} onChange={e=>setPassword(e.target.value)} disabled={state==="saving"}/>
        </div>
        <div className="login-field">
          <label className="login-label" htmlFor="invite-repeat">{he?"אימות סיסמה":"Confirm password"}</label>
          <input className="login-input" id="invite-repeat" type="password" autoComplete="new-password" value={repeat} onChange={e=>setRepeat(e.target.value)} disabled={state==="saving"}/>
        </div>
        <button type="submit" className="login-submit" disabled={state==="saving"||!passwordIsValid(password,repeat)}>{state==="saving"?(he?"שומר...":"Saving..."):(he?"שמירת סיסמה":"Save password")}</button>
      </form>:null}
      {words[state]&&<p role={state==="saved"?"status":"alert"} className={state==="saved"?"login-subtitle":"login-error"}>{words[state]}</p>}
      <div className="login-form"><a href="/login">{he?"חזרה לכניסה":"Return to sign in"}</a></div>
    </div>
  </div>;
}

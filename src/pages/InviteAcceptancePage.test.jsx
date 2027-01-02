// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import {cleanup,fireEvent,render,screen} from "@testing-library/react";
import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {LanguageProvider} from "../i18n/LanguageContext";
import InviteAcceptancePage from "./InviteAcceptancePage";
const hash="synthetic_token_hash_for_test";
beforeEach(()=>{
  localStorage.clear();localStorage.setItem("mc_ui_lang","he");
  localStorage.setItem("mc_role","admin");
  window.history.replaceState({},"","/auth/accept-invite#token_hash="+hash+"&type=invite");
});
afterEach(()=>{cleanup();localStorage.clear();window.history.replaceState({},"","/");});
it("scrubs the URL, waits for click and handles Hebrew password setup without altering the existing login",async()=>{
  const controller={begin:vi.fn(async()=>"verified"),setPassword:vi.fn(async()=>"password_saved_pending_activation"),close:vi.fn()};
  const factory=vi.fn(()=>controller);
  render(<LanguageProvider><InviteAcceptancePage enabled proofEnabled createController={factory}/></LanguageProvider>);
  expect(window.location.hash).toBe("");
  expect(document.documentElement.dir).toBe("rtl");
  expect(factory).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button",{name:"אימות ההזמנה"}));
  const password=await screen.findByLabelText("סיסמה חדשה");
  expect(controller.begin).toHaveBeenCalledWith(hash);
  fireEvent.change(password,{target:{value:"synthetic-password-long"}});
  expect(screen.getByRole("button",{name:"שמירת סיסמה"})).toBeDisabled();
  fireEvent.change(screen.getByLabelText("אימות סיסמה"),{target:{value:"synthetic-password-long"}});
  fireEvent.click(screen.getByRole("button",{name:"שמירת סיסמה"}));
  expect(await screen.findByRole("status")).toHaveTextContent("החשבון עדיין ממתין להפעלה");
  expect(controller.setPassword).toHaveBeenCalledWith("synthetic-password-long","synthetic-password-long");
  expect(screen.queryByLabelText("סיסמה חדשה")).not.toBeInTheDocument();
  expect(screen.getByRole("link",{name:"אימות התחברות בסיסמה"})).toHaveAttribute("href","/auth/verify-invite-password");
  expect(localStorage.getItem("mc_role")).toBe("admin");
  fireEvent.click(screen.getByRole("button",{name:"English"}));
  expect(screen.getByRole("status")).toHaveTextContent("still requires administrator activation");
  expect(document.documentElement.dir).toBe("ltr");
});
it("disabled callback scrubs tokens and never constructs an Auth controller",()=>{
  const factory=vi.fn();
  render(<LanguageProvider><InviteAcceptancePage createController={factory}/></LanguageProvider>);
  expect(screen.getByRole("alert")).toHaveTextContent("אינה זמינה");
  expect(window.location.hash).toBe("");
  expect(factory).not.toHaveBeenCalled();
});

it("proof screen uses a fresh login, scrubs credentials from inputs, and stays pending in both languages",async()=>{
  const controller={submit:vi.fn(async()=>"proof_recorded_pending_review"),close:vi.fn()};
  const factory=vi.fn(()=>controller);
  window.history.replaceState({},"","/auth/verify-invite-password");
  render(<LanguageProvider><InviteAcceptancePage enabled proofMode createProofController={factory}/></LanguageProvider>);
  expect(factory).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("כתובת דוא״ל"),{target:{value:"pending@example.invalid"}});
  fireEvent.change(screen.getByLabelText("סיסמה"),{target:{value:"synthetic-password-long"}});
  fireEvent.click(screen.getByRole("button",{name:"אימות התחברות והתנתקות"}));
  expect(await screen.findByRole("status")).toHaveTextContent("החשבון עדיין ממתין");
  expect(controller.submit).toHaveBeenCalledExactlyOnceWith("pending@example.invalid","synthetic-password-long");
  expect(screen.queryByLabelText("סיסמה")).not.toBeInTheDocument();
  expect(localStorage.getItem("mc_role")).toBe("admin");
  fireEvent.click(screen.getByRole("button",{name:"English"}));
  expect(screen.getByRole("status")).toHaveTextContent("requires administrator review and activation");
  expect(document.documentElement.dir).toBe("ltr");
});
it("disabled proof cannot create an isolated Auth client",()=>{
  const factory=vi.fn();
  render(<LanguageProvider><InviteAcceptancePage proofMode createProofController={factory}/></LanguageProvider>);
  expect(screen.getByRole("alert")).toHaveTextContent("אינה זמינה");
  expect(screen.queryByLabelText("סיסמה")).not.toBeInTheDocument();
  expect(factory).not.toHaveBeenCalled();
});

it("uncertain password proof clears credentials and does not offer a blind retry",async()=>{
  const controller={submit:vi.fn(async()=>"reconciliation_required"),close:vi.fn()};
  render(<LanguageProvider><InviteAcceptancePage enabled proofMode createProofController={()=>controller}/></LanguageProvider>);
  fireEvent.change(screen.getByLabelText("כתובת דוא״ל"),{target:{value:"pending@example.invalid"}});
  fireEvent.change(screen.getByLabelText("סיסמה"),{target:{value:"synthetic-password-long"}});
  fireEvent.click(screen.getByRole("button",{name:"אימות התחברות והתנתקות"}));
  expect(await screen.findByRole("alert")).toHaveTextContent("פנו למנהל המערכת");
  expect(screen.queryByLabelText("סיסמה")).not.toBeInTheDocument();
  expect(screen.queryByRole("button",{name:"אימות התחברות והתנתקות"})).not.toBeInTheDocument();
});

it("role-change form reuses the layout and accepts an existing password without changing it",async()=>{
  const controller={submit:vi.fn(async()=>"proof_recorded_pending_review"),close:vi.fn()};
  const factory=vi.fn(()=>controller);
  window.history.replaceState({},"","/auth/verify-role-change");
  render(<LanguageProvider><InviteAcceptancePage enabled proofMode roleChange createProofController={factory}/></LanguageProvider>);
  expect(screen.getByText("אימות והתנתקות לאחר שינוי הרשאה")).toBeInTheDocument();
  expect(screen.queryByLabelText("סיסמה חדשה")).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("כתובת דוא״ל"),{target:{value:"pending@example.invalid"}});
  fireEvent.change(screen.getByLabelText("סיסמה"),{target:{value:"existing"}});
  fireEvent.click(screen.getByRole("button",{name:"אימות התחברות והתנתקות"}));
  expect(await screen.findByRole("status")).toHaveTextContent("עדיין ממתין לאימות");
  expect(factory).toHaveBeenCalledWith({roleChange:true});
  expect(controller.submit).toHaveBeenCalledExactlyOnceWith("pending@example.invalid","existing");
  expect(screen.queryByLabelText("סיסמה")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button",{name:"English"}));
  expect(screen.getByRole("status")).toHaveTextContent("still requires administrator verification");
});
it("disabled role-change flow never creates a client",()=>{
  const factory=vi.fn();
  render(<LanguageProvider><InviteAcceptancePage proofMode roleChange createProofController={factory}/></LanguageProvider>);
  expect(screen.getByRole("alert")).toHaveTextContent("אינו זמין");
  expect(screen.queryByLabelText("סיסמה")).not.toBeInTheDocument();
  expect(factory).not.toHaveBeenCalled();
});

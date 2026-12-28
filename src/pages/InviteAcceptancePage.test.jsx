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
  render(<LanguageProvider><InviteAcceptancePage enabled createController={factory}/></LanguageProvider>);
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

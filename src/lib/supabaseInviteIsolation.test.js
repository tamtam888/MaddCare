// @vitest-environment jsdom
import {afterEach,expect,it,vi} from "vitest";
const sdk=vi.hoisted(()=>({createClient:vi.fn(()=>({}))}));
vi.mock("@supabase/supabase-js",()=>({createClient:sdk.createClient}));
afterEach(()=>{vi.resetModules();vi.clearAllMocks();window.history.replaceState({},"","/");});
it.each(["/auth/accept-invite","/auth/verify-invite-password","/auth/verify-invite-password/","/auth/verify-role-change","/auth/verify-role-change/"])("does not let the normal client process callback credentials or load its persisted session at %s",async path=>{
  window.history.replaceState({},"",path+"#access_token=synthetic");
  await import("./supabase");
  expect(sdk.createClient).toHaveBeenCalledExactlyOnceWith(expect.any(String),expect.any(String),{auth:{
    detectSessionInUrl:false,persistSession:false,autoRefreshToken:false,storageKey:"mc-inactive-main-client-v1"}});
});
it("leaves normal clinical client initialization unchanged",async()=>{
  window.history.replaceState({},"","/login");
  await import("./supabase");
  expect(sdk.createClient).toHaveBeenCalledExactlyOnceWith(expect.any(String),expect.any(String),undefined);
});

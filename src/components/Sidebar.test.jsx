// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MemoryRouter, useLocation } from "react-router-dom";
import Sidebar from "./Sidebar.jsx";

vi.mock("../lib/pilotSession.js", () => ({ syntheticAuth: true, currentPilotIdentity: () => null, signOutPilot: vi.fn() }));
vi.mock("../medplumClient", () => ({ medplum: { signOut: vi.fn() } }));
vi.mock("../hooks/useAuthContext", () => ({
  useAuthContext: () => ({ role: "therapist", therapistId: "synthetic", isAdmin: false, setRole: vi.fn(), setTherapistId: vi.fn() }),
}));
vi.mock("../i18n/LanguageContext", () => ({ useLanguage: () => ({ t: key => key, dir: "ltr" }) }));
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function RouteLabel() {
  const location = useLocation();
  return <output data-testid="route">{location.pathname}</output>;
}
it("keeps the treatment route on cancelled sidebar navigation, then permits confirmed navigation", () => {
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  render(<MemoryRouter initialEntries={["/treatment"]}><Sidebar hasUnsavedTreatment /><RouteLabel /></MemoryRouter>);
  fireEvent.click(screen.getByRole("link", { name: "patients" }));
  expect(screen.getByTestId("route").textContent).toBe("/treatment");
  expect(confirm).toHaveBeenCalledWith("visitUnsavedConfirm");
  confirm.mockReturnValue(true);
  fireEvent.click(screen.getByRole("link", { name: "patients" }));
  expect(screen.getByTestId("route").textContent).toBe("/patients");
});
it("does not sign out when the user cancels the draft warning", () => {
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  render(<MemoryRouter initialEntries={["/treatment"]}><Sidebar hasUnsavedTreatment /><RouteLabel /></MemoryRouter>);
  fireEvent.click(screen.getByRole("button", { name: "signOut" }));
  expect(confirm).toHaveBeenCalledWith("visitUnsavedConfirm");
  expect(screen.getByTestId("route").textContent).toBe("/treatment");
});

// @vitest-environment jsdom
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import AttachReports from "./AttachReports";
vi.mock("../i18n/LanguageContext",()=>({useLanguage:()=>({t:key=>key,lang:"he"})}));
afterEach(()=>{cleanup();vi.unstubAllGlobals()});
it("previews redacted selected clinical content, preserves local header, and sends only after approval",async()=>{
  const fetchMock=vi.fn().mockResolvedValue({ok:true,json:async()=>({reportText:"Clinical report.",kpi:{}})});
  vi.stubGlobal("fetch",fetchMock);
  const patient={firstName:"דנה",lastName:"דוגמה",idNumber:"987654321",email:"fixture@example.invalid",carePlan:{goals:[{title:"דנה goal",notes:"fixture@example.invalid"}],exercises:[{name:"דוגמה exercise",instructions:"3 sets"}]}};
  render(<AttachReports patient={patient} patientId={patient.idNumber} selectedEntries={[{type:"visit",title:"דנה",date:"2026-12-01",summary:"דוגמה כאב 5/10. 987654321"}]} totalHistoryCount={1} />);
  fireEvent.click(screen.getByRole("button",{name:"reportFillPatientDetails"}));
  fireEvent.click(screen.getByRole("button",{name:"reportGenerateWithCount"}));
  const preview=screen.getByLabelText("aiOutgoingPreview");
  expect(preview.value).not.toMatch(/דנה|דוגמה|987654321|fixture@example.invalid|2026-12-01/);
  expect(preview.value).toContain("5/10");
  expect(fetchMock).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button",{name:"aiSendReviewed"}));
  await waitFor(()=>expect(fetchMock).toHaveBeenCalledTimes(1));
  const body=fetchMock.mock.calls[0][1].body;
  expect(body).not.toMatch(/דנה|דוגמה|987654321|fixture@example.invalid|2026-12-01/);
  expect(body).toContain("3 sets");
});

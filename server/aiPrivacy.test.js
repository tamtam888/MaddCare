import { describe, expect, it } from "vitest";
import { redactClinicalText, redactClinicalPayload } from "./aiPrivacy.js";

describe("clinical outbound privacy (synthetic)", () => {
  const patient = {
    idNumber:"987654321", firstName:"דנה", lastName:"דוגמה",
    phone:"050-123-4567", email:"fixture@example.invalid",
    street:"Synthetic Street", city:"Fixture City", dob:"1980-01-02",
  };
  it("removes known Hebrew names and English demographics while retaining clinical measurements", () => {
    const source="לדנה דוגמה כאב 5/10, בוצעו 3 סטים של 10. 987654321 050-123-4567 fixture@example.invalid Synthetic Street Fixture City 1980-01-02";
    const result=redactClinicalText(source,patient);
    for(const value of Object.values(patient)) expect(result).not.toContain(value);
    expect(result).toContain("כאב 5/10");
    expect(result).toContain("3 סטים של 10");
    expect(source).toContain(patient.idNumber);
  });
  it("removes generic emails, dates, formatted numbers and URLs without a patient object", () => {
    const sample="Test x@example.invalid, +1 (202) 555-0199, 01/02/2000, 123 456 789, https://example.invalid/patient/alpha";
    const output=redactClinicalText(sample);
    expect(output).not.toMatch(/example\.invalid|555|2000|456/);
  });
  it("redacts names and identifiers in every allowlisted report field without mutating input", () => {
    const payload={visits:[{visitNo:1,title:"דנה",summary:"דוגמה pain 3/10",hasAudio:true}],carePlan:{goals:[{title:"דנה",notes:patient.email}],exercises:[{instructions:patient.idNumber}]},totalHistoryCount:5};
    const result=redactClinicalPayload(payload,patient);
    expect(JSON.stringify(result)).not.toMatch(/דנה|דוגמה|fixture@example.invalid|987654321/);
    expect(result.visits[0]).toMatchObject({visitNo:1,hasAudio:true});
    expect(result.visits[0].summary).toContain("pain 3/10");
    expect(payload.visits[0].title).toBe("דנה");
  });
});

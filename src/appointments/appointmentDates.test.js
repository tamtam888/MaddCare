import { describe, it, expect } from "vitest";
import { localDateKey, parseCalendarDate, defaultAppointmentSlot, parseAppointmentDateTime } from "./appointmentDates";

describe("pilot appointment dates", () => {
  it("keeps selected date instead of today or tomorrow", () => {
    const now = new Date(2026, 11, 25, 21);
    const slot = defaultAppointmentSlot("2027-01-12", now);
    expect(localDateKey(slot.start)).toBe("2027-01-12");
    expect(slot.start.getHours()).toBe(9);
    expect(slot.end.getTime() - slot.start.getTime()).toBe(30 * 60 * 1000);
    expect(localDateKey(defaultAppointmentSlot("2026-12-25", now).start)).toBe("2026-12-25");
  });
  it("uses the next hour for today during working hours", () => {
    expect(defaultAppointmentSlot("2026-12-25", new Date(2026, 11, 25, 13, 15)).start.getHours()).toBe(14);
  });
  it("rejects invalid or cleared date fields without substituting the current time", () => {
    expect(parseCalendarDate("2026-02-30")).toBeNull();
    expect(defaultAppointmentSlot("")).toBeNull();
    expect(parseAppointmentDateTime("")).toBe("");
    expect(parseAppointmentDateTime("2026-02-30T10:15")).toBe("");
    expect(parseAppointmentDateTime("2026-12-25T10:15")).toBe(new Date(2026, 11, 25, 10, 15).toISOString());
  });
});

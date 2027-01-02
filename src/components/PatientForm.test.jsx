// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import PatientForm from "./PatientForm.jsx";
vi.mock("../i18n/LanguageContext", () => ({ useLanguage: () => ({ t: key => key }) }));
afterEach(cleanup);
const patient = { idNumber: "123456789", firstName: "Synthetic", lastName: "Patient", phone: "0501234567", email: "synthetic@example.invalid", history: [{ id: "original-note" }], reports: [{ id: "original-report" }] };
it("emits only explicitly changed form fields, including clearing an optional value", () => {
  const onSubmit = vi.fn();
  const { container, rerender } = render(<PatientForm isOpen initialValues={patient} onSubmit={onSubmit} />);
  fireEvent.change(container.querySelector('input[name="email"]'), { target: { value: "" } });
  rerender(<PatientForm isOpen initialValues={{ ...patient, phone: "0507654321", history: [{ id: "new-note" }] }} onSubmit={onSubmit} />);
  fireEvent.click(screen.getByRole("button", { name: "saveChanges" }));
  expect(onSubmit).toHaveBeenCalledWith({ _formPatch: true, _originalIdNumber: patient.idNumber, email: "" });
});
it("uses the newly entered date rather than the old date when submitting", () => {
  const onSubmit = vi.fn();
  const { container } = render(<PatientForm isOpen initialValues={{ ...patient, dob: "2000-01-01" }} onSubmit={onSubmit} />);
  fireEvent.change(container.querySelector('input[name="dobText"]'), { target: { value: "02/03/2001" } });
  fireEvent.click(screen.getByRole("button", { name: "saveChanges" }));
  expect(onSubmit).toHaveBeenCalledWith({ _formPatch: true, _originalIdNumber: patient.idNumber, dob: "2001-03-02" });
});

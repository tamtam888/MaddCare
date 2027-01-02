// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import InlineEditable from "./InlineEditable";
import VideoPanel from "./VideoPanel";
import PatientHeader from "./PatientHeader";

afterEach(cleanup);

describe("InlineEditable regression", () => {
  it("provides a focusable native editing button without submitting a form", () => {
    const submit = vi.fn((event) => event.preventDefault());
    render(<form onSubmit={submit}><InlineEditable value="Synthetic contact" /></form>);
    const button = screen.getByRole("button", { name: "Synthetic contact" });
    expect(button.type).toBe("button");
    button.focus();
    expect(document.activeElement).toBe(button);
    fireEvent.click(button);
    expect(document.activeElement).toBe(screen.getByRole("textbox"));
    expect(submit).not.toHaveBeenCalled();
  });

  it("starts editing the latest displayed value after a prop change", () => {
    const onChange = vi.fn();
    const { rerender } = render(<InlineEditable value="Original" onChange={onChange} />);
    rerender(<InlineEditable value="Updated" onChange={onChange} />);
    fireEvent.click(screen.getByText("Updated"));
    expect(screen.getByRole("textbox").value).toBe("Updated");
    fireEvent.blur(screen.getByRole("textbox"));
    expect(onChange).not.toHaveBeenCalled();
  });

  it("commits an edited value once on blur", () => {
    const onChange = vi.fn();
    render(<InlineEditable value="Original" onChange={onChange} />);
    fireEvent.click(screen.getByText("Original"));
    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: "Edited" } });
    fireEvent.blur(input);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith("Edited");
  });

  it("does not overwrite a newer prop when an untouched editor loses focus", () => {
    const onChange = vi.fn();
    const { rerender } = render(<InlineEditable value="Original" onChange={onChange} />);
    fireEvent.click(screen.getByText("Original"));
    rerender(<InlineEditable value="Newer" onChange={onChange} />);
    fireEvent.blur(screen.getByRole("textbox"));
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByText("Newer")).toBeTruthy();
  });

  it("renders and edits an empty value", () => {
    render(<InlineEditable value="" placeholder="Empty field" />);
    fireEvent.click(screen.getByText("Empty field"));
    expect(screen.getByRole("textbox").value).toBe("");
  });
});

describe("VideoPanel regression", () => {
  it("resets loading when switching media sources", () => {
    const { rerender } = render(<VideoPanel open src="about:blank#one" title="Synthetic media" />);
    expect(screen.getByText("Loading…")).toBeTruthy();
    fireEvent.load(screen.getByTitle("Synthetic media"));
    expect(screen.queryByText("Loading…")).toBeNull();
    rerender(<VideoPanel open src="about:blank#two" title="Synthetic media" />);
    expect(screen.getByText("Loading…")).toBeTruthy();
    expect(screen.getByTitle("Synthetic media").getAttribute("src")).toBe("about:blank#two");
  });

  it("closes on Escape and removes the listener when hidden", () => {
    const onClose = vi.fn();
    const { rerender } = render(<VideoPanel open src="about:blank" onClose={onClose} />);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    rerender(<VideoPanel open={false} src="about:blank" onClose={onClose} />);
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("calls the close handler from the close button", () => {
    const onClose = vi.fn();
    render(<VideoPanel open src="about:blank" onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

it("prioritizes treatment and retains access to patient record management actions", () => {
  const start = vi.fn();
  const exportPatient = vi.fn();
  const { container } = render(<PatientHeader patient={{ firstName: "Synthetic", idNumber: "test" }} onStartTreatment={start} onExport={exportPatient} />);
  const primary = container.querySelector(".pd-treatment-primary");
  fireEvent.click(primary);
  expect(start).toHaveBeenCalledTimes(1);
  const management = container.querySelector(".pd-secondary-actions");
  expect(management.open).toBe(false);
  fireEvent.click(management.querySelector("summary"));
  expect(management.open).toBe(true);
  fireEvent.click(management.querySelector("button"));
  expect(exportPatient).toHaveBeenCalledTimes(1);
});

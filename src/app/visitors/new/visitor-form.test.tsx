import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { createVisitorPass, type VisitorActionState } from "../actions";
import { VisitorForm } from "./visitor-form";

vi.mock("../actions", () => ({ createVisitorPass: vi.fn() }));
const createPass = vi.mocked(createVisitorPass);

beforeEach(() => createPass.mockReset());
afterEach(cleanup);

it("creates a pass for today with nothing filled in", async () => {
  createPass.mockResolvedValue({});
  render(<VisitorForm requestKey="key" />);
  await userEvent.click(screen.getByRole("button", { name: "Create guest pass" }));

  await waitFor(() => expect(createPass).toHaveBeenCalledTimes(1));
  const data = createPass.mock.calls[0][1];
  expect(data.get("duration")).toBe("today");
  expect(data.get("label")).toBe("");
  expect(data.has("guest_phone")).toBe(false);
});

it("keeps the custom period and label when a rejected form is corrected", async () => {
  createPass.mockResolvedValue({ error: "The end time must be after the start time." });
  render(<VisitorForm requestKey="key" />);
  await userEvent.click(screen.getByRole("radio", { name: "Custom" }));
  await userEvent.type(screen.getByLabelText(/^Label/), "Lunch");
  fireEvent.change(screen.getByLabelText("Starts"), { target: { value: "2027-01-02T12:00" } });
  fireEvent.change(screen.getByLabelText("Ends"), { target: { value: "2027-01-02T11:00" } });
  await userEvent.click(screen.getByRole("button", { name: "Create guest pass" }));
  await screen.findByRole("alert");

  fireEvent.change(screen.getByLabelText("Ends"), { target: { value: "2027-01-02T15:00" } });
  await userEvent.click(screen.getByRole("button", { name: "Create guest pass" }));
  await waitFor(() => expect(createPass).toHaveBeenCalledTimes(2));
  const data = createPass.mock.calls[1][1];
  expect(Object.fromEntries(data)).toMatchObject({
    duration: "custom",
    label: "Lunch",
    custom_start: "2027-01-02T12:00",
    custom_end: "2027-01-02T15:00",
  });
});

it("shows progress and blocks a second tap while creating", async () => {
  let finish!: (state: VisitorActionState) => void;
  createPass.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
  render(<VisitorForm requestKey="key" />);
  await userEvent.click(screen.getByRole("button", { name: "Create guest pass" }));
  expect(await screen.findByText("Creating pass…", { selector: "[aria-live]" })).toBeInTheDocument();
  expect(document.querySelector("button[type=submit]")).toBeDisabled();
  finish({});
  await waitFor(() => expect(document.querySelector("button[type=submit]")).toBeEnabled());
});

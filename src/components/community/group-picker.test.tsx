import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { GroupPicker, type PickerGroup, type PickerSection } from "./group-picker";

vi.mock("next/navigation", () => ({ unstable_rethrow: vi.fn() }));
vi.mock("next/link", () => ({
  default: ({ href, children, ...props }: { href: string; children: React.ReactNode }) => <a href={href} {...props}>{children}</a>,
  useLinkStatus: () => ({ pending: false }),
}));

afterEach(cleanup);

function group(id: string, name: string, extra: Partial<PickerGroup> = {}): PickerGroup {
  return { id, name, purpose: `About ${name}`, audience: null, needs_approval: false, choosable: true, status: null, ...extra };
}

const sections: PickerSection[] = [
  {
    key: "home",
    title: "For Bellavista",
    groups: [
      group("a", "Block C", { status: "joined", audience: "People living in Block C" }),
      group("b", "Bellavista Owners", { needs_approval: true }),
    ],
  },
  {
    key: "services",
    title: "Estate services",
    groups: [
      group("c", "Security", { status: "waiting", needs_approval: true }),
      group("d", "Water", { status: "leaving" }),
      group("e", "Gardening", { status: "declined", needs_approval: true }),
      group("f", "Security Leadership", { choosable: false }),
      group("g", "Old Committee", { choosable: false, status: "joined" }),
    ],
  },
];

function setup(props: Partial<Parameters<typeof GroupPicker>[0]> = {}) {
  const action = vi.fn<(formData: FormData) => Promise<void>>().mockResolvedValue(undefined);
  render(<GroupPicker sections={sections} action={action} personName="Brian" approves={false} cancelHref="/community-access" {...props} />);
  return action;
}

const box = (name: string) => screen.getByRole("checkbox", { name });

describe("GroupPicker", () => {
  it("ticks the groups already chosen and leaves the rest unticked", () => {
    setup();
    expect(box("Block C")).toBeChecked();
    expect(box("Security")).toBeChecked();
    expect(box("Bellavista Owners")).not.toBeChecked();
    expect(box("Water")).not.toBeChecked();
    expect(box("Gardening")).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Save 2 groups" })).toBeInTheDocument();
  });

  it("shows where each chosen group has got to", () => {
    setup();
    const row = (name: string) => box(name).closest("li") as HTMLElement;
    expect(within(row("Block C")).getByText("In the group")).toBeInTheDocument();
    expect(within(row("Security")).getByText("Waiting for a moderator")).toBeInTheDocument();
    expect(within(row("Water")).getByText("Being removed")).toBeInTheDocument();
    expect(within(row("Gardening")).getByText("A moderator said no")).toBeInTheDocument();
    expect(within(row("Gardening")).getByText("Tick it to ask again.")).toBeInTheDocument();
    expect(within(row("Block C")).getByText("People living in Block C")).toBeInTheDocument();
  });

  it("marks a group a moderator has to agree to, but not once it has been asked for", () => {
    setup();
    const row = (name: string) => box(name).closest("li") as HTMLElement;
    expect(within(row("Bellavista Owners")).getByText("A moderator approves this one")).toBeInTheDocument();
    expect(within(row("Security")).queryByText("A moderator approves this one")).not.toBeInTheDocument();
    expect(within(row("Block C")).queryByText("A moderator approves this one")).not.toBeInTheDocument();
  });

  it("says nothing about approval when a moderator is choosing", () => {
    setup({ approves: true });
    expect(screen.queryByText("A moderator approves this one")).not.toBeInTheDocument();
    expect(screen.queryByText("Tick it to ask again.")).not.toBeInTheDocument();
  });

  it("shows a group that cannot be chosen without a tick box", () => {
    setup();
    expect(screen.queryByRole("checkbox", { name: "Security Leadership" })).not.toBeInTheDocument();
    const row = screen.getByText("Security Leadership").closest("li") as HTMLElement;
    expect(within(row).getByText("Its members are chosen by the group itself.")).toBeInTheDocument();
  });

  it("counts the ticks on the save button as they change", async () => {
    setup();
    await userEvent.click(box("Bellavista Owners"));
    expect(screen.getByRole("button", { name: "Save 3 groups" })).toBeInTheDocument();
    expect(screen.getByText("1 group needs a moderator to agree first.")).toBeInTheDocument();
    await userEvent.click(box("Bellavista Owners"));
    await userEvent.click(box("Security"));
    expect(screen.getByRole("button", { name: "Save 1 group" })).toBeInTheDocument();
    await userEvent.click(box("Block C"));
    expect(screen.getByRole("button", { name: "Save with no groups" })).toBeInTheDocument();
    expect(screen.getByText("Brian will be taken out of 1 group.")).toBeInTheDocument();
  });

  it("filters by what is typed and tells screen readers how many were found", async () => {
    setup();
    await userEvent.type(screen.getByLabelText("Find a group"), "services secur");
    expect(screen.queryByRole("checkbox", { name: "Block C" })).not.toBeInTheDocument();
    expect(box("Security")).toBeInTheDocument();
    expect(screen.getByText("2 groups found")).toBeInTheDocument();
    await userEvent.clear(screen.getByLabelText("Find a group"));
    await userEvent.type(screen.getByLabelText("Find a group"), "zzz");
    expect(screen.getByText(/No group matches “zzz”/)).toBeInTheDocument();
  });

  it("saves every ticked group, including ones a search has hidden, each exactly once", async () => {
    const action = setup();
    await userEvent.click(box("Bellavista Owners"));
    await userEvent.type(screen.getByLabelText("Find a group"), "water");
    await userEvent.click(box("Water"));
    await userEvent.click(screen.getByRole("button", { name: "Save 4 groups" }));

    await waitFor(() => expect(action).toHaveBeenCalledTimes(1));
    const sent = action.mock.calls[0][0].getAll("group").map(String);
    // "g" cannot be ticked or unticked here, so the place the person already has is kept.
    expect([...sent].sort()).toEqual(["a", "b", "c", "d", "g"]);
  });

  it("keeps the ticks after the search is cleared", async () => {
    setup();
    await userEvent.click(box("Block C"));
    await userEvent.type(screen.getByLabelText("Find a group"), "water");
    await userEvent.clear(screen.getByLabelText("Find a group"));
    expect(box("Block C")).not.toBeChecked();
    expect(box("Security")).toBeChecked();
  });

  it("does not save when Enter is pressed in the search box", async () => {
    const action = setup();
    await userEvent.type(screen.getByLabelText("Find a group"), "water{Enter}");
    expect(action).not.toHaveBeenCalled();
  });

  it("says so, and keeps the ticks, when the save cannot reach the server", async () => {
    const action = setup();
    action.mockRejectedValue(new Error("Failed to fetch"));
    await userEvent.click(box("Bellavista Owners"));
    await userEvent.click(screen.getByRole("button", { name: "Save 3 groups" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("nothing was saved");
    await waitFor(() => expect(screen.getByRole("button", { name: "Save 3 groups" })).toBeEnabled());
    expect(box("Bellavista Owners")).toBeChecked();
    expect(box("Block C")).toBeChecked();
  });

  it("lists the person's own groups first, each once, and the rest below", () => {
    setup();
    const theirs = screen.getByRole("region", { name: "Chosen for Brian" });
    const names = within(theirs).getAllByRole("listitem").map((item) => item.querySelector("[id*='-name-']")?.textContent);
    // Chosen, refused and being removed, in the order of the list; one that cannot be unticked is still shown.
    expect(names).toEqual(["Block C", "Security", "Water", "Gardening", "Old Committee"]);
    expect(within(theirs).getByText("A moderator said no")).toBeInTheDocument();

    expect(screen.getAllByRole("checkbox", { name: "Block C" })).toHaveLength(1);
    expect(screen.getAllByText("Block C")).toHaveLength(1);
    const home = screen.getByRole("region", { name: "For Bellavista" });
    expect(within(home).getAllByRole("checkbox")).toHaveLength(1);
    expect(within(screen.getByRole("region", { name: "Estate services" })).queryByRole("checkbox")).not.toBeInTheDocument();
  });

  it("calls the first section the homeowner's own when they choose for themselves", () => {
    setup({ personName: "You" });
    expect(screen.getByRole("region", { name: "Your groups so far" })).toBeInTheDocument();
  });

  it("has no first section for someone with no groups yet", () => {
    setup({ sections: [{ key: "home", title: "For Bellavista", groups: [group("b", "Bellavista Owners"), group("z", "Old", { status: "left" })] }] });
    expect(screen.queryByRole("region", { name: "Chosen for Brian" })).not.toBeInTheDocument();
    expect(screen.getAllByRole("region")).toHaveLength(1);
  });

  it("unticks a group in the first section like anywhere else, and keeps it there", async () => {
    const action = setup();
    const theirs = screen.getByRole("region", { name: "Chosen for Brian" });
    await userEvent.click(within(theirs).getByRole("checkbox", { name: "Block C" }));
    expect(within(theirs).getByRole("checkbox", { name: "Block C" })).not.toBeChecked();
    expect(screen.getByText("Brian will be taken out of 1 group.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Save 1 group" }));

    await waitFor(() => expect(action).toHaveBeenCalledTimes(1));
    expect(action.mock.calls[0][0].getAll("group").map(String).sort()).toEqual(["c", "g"]);
  });

  it("filters the first section by what is typed too", async () => {
    setup();
    await userEvent.type(screen.getByLabelText("Find a group"), "water");
    const theirs = screen.getByRole("region", { name: "Chosen for Brian" });
    expect(within(theirs).getAllByRole("listitem")).toHaveLength(1);
    expect(screen.getAllByRole("region")).toHaveLength(1);
  });

  it("shows a line under the list when given one", () => {
    setup({ footnote: "Everyone on your list is also added to Pearl Marina Community, the announcements group." });
    expect(screen.getByText(/also added to Pearl Marina Community/)).toBeInTheDocument();
    expect(screen.getByPlaceholderText("Find a group, e.g. Block C")).toBeInTheDocument();
  });

  it("offers a way back without saving", () => {
    setup({ cancelHref: "/somewhere" });
    expect(screen.getByRole("link", { name: /Cancel/ })).toHaveAttribute("href", "/somewhere");
  });
});

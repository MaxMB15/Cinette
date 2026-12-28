// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProviderGroup } from "@/lib/types";
import { choicesFor, makeGroup } from "@/test/group-fixtures";
import { wrapperFor } from "@/test/query";

const providers = vi.hoisted(() => ({ list: [] as { id: string; name: string }[] }));
vi.mock("@/hooks/useChannels", () => ({
	useChannels: () => ({ providers: providers.list }),
	useProviderIds: () => providers.list.map((p) => p.id),
}));
vi.mock("@/lib/tauri", () => ({
	getGroupOrder: vi.fn(async () => []),
	getGroupChoices: vi.fn(),
	chooseGroups: vi.fn(),
	setHideNewGroups: vi.fn(),
}));

import { chooseGroups, getGroupChoices, setHideNewGroups } from "@/lib/tauri";
import { TvGroupPicker } from "./TvGroupPicker";

const US_NEWS = makeGroup("US| News", { channelCount: 1200 });
const US_KIDS = makeGroup("US| Kids", { channelCount: 20, hidden: true });
const XMAS = makeGroup("Christmas", { channelCount: 5 });
const FILMS = makeGroup("Films", { contentType: "movie", channelCount: 1 });
const OTHER = makeGroup("NL| Nieuws", { providerId: "p2" });

const onClose = vi.fn();
const setUp = async (groups: ProviderGroup[] = [US_NEWS, US_KIDS, XMAS, FILMS]) => {
	vi.mocked(getGroupChoices).mockResolvedValue({ groups, hidingNew: [] });
	render(<TvGroupPicker kind="live" onClose={onClose} />, { wrapper: wrapperFor() });
	await waitFor(() => expect(screen.queryByText("Loading the groups")).toBeNull());
};
const rows = (name: string) =>
	within(screen.getByRole("listbox", { name }))
		.queryAllByRole("option")
		.map((row) => row.textContent);
const press = async (el: HTMLElement) => {
	fireEvent.click(el);
	await act(async () => {});
};
const button = (name: string) => screen.getByRole("button", { name });
const option = (text: string) =>
	screen.getAllByRole("option").find((row) => row.textContent === text)!;
const lastSaved = () => vi.mocked(chooseGroups).mock.lastCall?.[0];

describe("TvGroupPicker", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		localStorage.clear();
		vi.mocked(chooseGroups).mockResolvedValue(undefined);
		vi.mocked(setHideNewGroups).mockResolvedValue(undefined);
		providers.list = [{ id: "p1", name: "Main" }];
	});
	afterEach(cleanup);

	it("lists the groups and prefixes with what shows of each, and starts in the groups", async () => {
		await setUp();
		expect(rows("Groups")).toEqual([
			"US| News Shown 1,200",
			"US| Kids Hidden 20",
			"Christmas Shown 5",
		]);
		expect(rows("Starts with")).toEqual(["US Some shown 1 of 2", "Other Shown 1 of 1"]);
		expect(option("US| News Shown 1,200")).toHaveFocus();
		expect(screen.getByRole("status")).toHaveTextContent(
			"2 of 3groups show, with 1,205 channels"
		);
		expect(screen.queryByRole("button", { name: /^Provider/ })).toBeNull();
	});

	it("ticks what shows, with a line for a prefix that shows in part", async () => {
		await setUp();
		const icon = (text: string) =>
			[...option(text).querySelectorAll("svg")].map((svg) => svg.classList[1]);
		expect(icon("US| News Shown 1,200")).toEqual(["lucide-check"]);
		expect(icon("US| Kids Hidden 20")).toEqual([]);
		expect(icon("US Some shown 1 of 2")).toEqual(["lucide-minus"]);
	});

	it("fits the prefixes under the buttons above them", async () => {
		await setUp();
		expect(screen.getByRole("listbox", { name: "Starts with" }).style.height).toBe("23.25rem");
	});

	it("says the groups load until they're there", () => {
		vi.mocked(getGroupChoices).mockReturnValue(new Promise(() => {}));
		render(<TvGroupPicker kind="live" onClose={onClose} />, { wrapper: wrapperFor() });
		expect(screen.getByRole("status")).toHaveTextContent("Loading the groups");
		// The columns take the focus once there's something in them.
		expect(button("Show all")).not.toHaveFocus();
	});

	it("hides a group that shows and shows one that's hidden, on OK", async () => {
		await setUp();
		await press(option("US| News Shown 1,200"));
		expect(lastSaved()).toEqual(choicesFor([US_NEWS], true));
		await press(option("US| Kids Hidden 20"));
		expect(lastSaved()).toEqual(choicesFor([US_KIDS], false));
	});

	it("shows a prefix's groups, and hides them when they all show", async () => {
		await setUp();
		await press(option("US Some shown 1 of 2"));
		expect(lastSaved()).toEqual(choicesFor([US_KIDS], false));
		await press(option("US Shown 2 of 2"));
		expect(lastSaved()).toEqual(choicesFor([US_NEWS, US_KIDS], true));
	});

	it("hides all and shows all", async () => {
		await setUp();
		await press(button("Hide all"));
		expect(lastSaved()).toEqual(choicesFor([US_NEWS, XMAS], true));
		expect(screen.getByRole("status").textContent).toBe("0 of 3groups show");
		await press(button("Show all"));
		expect(lastSaved()).toEqual(choicesFor([US_NEWS, US_KIDS, XMAS], false));
	});

	it("goes to another kind from its first group and prefix", async () => {
		await setUp();
		fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
		fireEvent.keyDown(option("US Some shown 1 of 2"), { key: "ArrowDown" });
		expect(option("Other Shown 1 of 1")).toHaveAttribute("aria-selected", "true");
		expect(button("Live TV")).toHaveAttribute("aria-pressed", "true");
		expect(button("Live TV")).toHaveClass("bg-white/20");
		expect(button("Movies")).toHaveAttribute("aria-pressed", "false");
		expect(button("Movies")).toHaveClass("bg-transparent");
		await press(button("Movies"));
		expect(button("Movies")).toHaveAttribute("aria-pressed", "true");
		expect(rows("Groups")).toEqual(["Films Shown 1"]);
		expect(screen.queryByRole("listbox", { name: "Starts with" })).toBeNull();
		await press(button("Live TV"));
		expect(option("US| News Shown 1,200")).toHaveAttribute("aria-selected", "true");
		expect(option("US Some shown 1 of 2")).toHaveAttribute("aria-selected", "true");
	});

	it("picks another provider", async () => {
		providers.list.push({ id: "p2", name: "Backup" });
		await setUp([US_NEWS, OTHER]);
		await press(button("Provider: Main"));
		const panel = screen.getByRole("dialog", { name: "Provider" });
		fireEvent.keyDown(within(panel).getByRole("option", { selected: true }), {
			key: "Escape",
		});
		expect(screen.queryByRole("dialog", { name: "Provider" })).toBeNull();
		expect(rows("Groups")).toEqual(["US| News Shown 1,200"]);
		await press(button("Provider: Main"));
		await press(option("Backup"));
		expect(screen.queryByRole("dialog", { name: "Provider" })).toBeNull();
		expect(rows("Groups")).toEqual(["NL| Nieuws Shown 10"]);
		expect(screen.getByText("When Backup adds a group")).toBeInTheDocument();
	});

	it("turns hiding new groups on and off", async () => {
		await setUp();
		await press(button("Show it"));
		expect(setHideNewGroups).toHaveBeenLastCalledWith("p1", true);
		await press(button("Hide it"));
		expect(setHideNewGroups).toHaveBeenLastCalledWith("p1", false);
		expect(button("Show it")).toBeInTheDocument();
	});

	it("says when a change fails", async () => {
		await setUp();
		vi.mocked(chooseGroups).mockRejectedValue("locked");
		await press(button("Hide all"));
		expect(await screen.findByText("That didn't work. Try again.")).toBeInTheDocument();
	});

	it("closes on Back", async () => {
		await setUp();
		fireEvent.keyDown(document.activeElement!, { key: "Escape" });
		expect(onClose).toHaveBeenCalledOnce();
	});
});

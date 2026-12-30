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

vi.mock("@/lib/tv-focus", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/lib/tv-focus")>()),
	moveFocus: vi.fn(() => true),
}));

import { chooseGroups, getGroupChoices, setHideNewGroups } from "@/lib/tauri";
import { moveFocus } from "@/lib/tv-focus";
import { TvGroupPicker } from "./TvGroupPicker";
import { TV_FADED } from "./ui";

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
		expect(rows("Groups")).toEqual(["US| News1,200", "US| Kids20", "Christmas5"]);
		expect(rows("Starts with")).toEqual(["All groups2 of 3", "US1 of 2", "Other1 of 1"]);
		expect(option("US| News1,200")).toHaveFocus();
		expect(screen.getByRole("status")).toHaveTextContent(/^2 of 3 show$/);
		expect(screen.queryByRole("button", { name: /^Provider/ })).toBeNull();
		expect(screen.getByRole("listbox", { name: "Groups" }).style.height).toBe("28.65rem");
	});

	it("has an open eye on what shows, and a crossed one on what's hidden, which fades", async () => {
		await setUp();
		const news = option("US| News1,200");
		const kids = option("US| Kids20");
		expect(within(news).getByLabelText("Shows")).toHaveClass("lucide-eye");
		expect(within(kids).getByLabelText("Hidden")).toHaveClass("lucide-eye-off");
		expect(news.firstElementChild).not.toHaveClass(TV_FADED);
		expect(kids.firstElementChild).toHaveClass(TV_FADED);
	});

	it("says the groups load until they're there", () => {
		vi.mocked(getGroupChoices).mockReturnValue(new Promise(() => {}));
		render(<TvGroupPicker kind="live" onClose={onClose} />, { wrapper: wrapperFor() });
		expect(screen.getByRole("status")).toHaveTextContent("Loading the groups");
		expect(screen.queryByText(/adds later/)).toBeNull();
		expect(screen.queryByRole("button")).toBeNull();
	});

	it("hides a group that shows and shows one that's hidden, on OK", async () => {
		await setUp();
		await press(option("US| News1,200"));
		expect(lastSaved()).toEqual(choicesFor([US_NEWS], true));
		await press(option("US| Kids20"));
		expect(lastSaved()).toEqual(choicesFor([US_KIDS], false));
	});

	it("lists a prefix's groups from the first as the cursor reaches it", async () => {
		await setUp();
		fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
		fireEvent.keyDown(option("All groups2 of 3"), { key: "ArrowDown" });
		expect(rows("Groups")).toEqual(["US| News1,200", "US| Kids20"]);
		expect(option("US| News1,200")).toHaveAttribute("aria-selected", "true");
		fireEvent.keyDown(option("US1 of 2"), { key: "ArrowDown" });
		expect(rows("Groups")).toEqual(["Christmas5"]);
		expect(button("Hide all 1 other groups")).toBeInTheDocument();
	});

	it("goes from a prefix to its groups with OK", async () => {
		await setUp();
		fireEvent.keyDown(option("All groups2 of 3"), { key: "Enter" });
		expect(moveFocus).toHaveBeenCalledExactlyOnceWith("right");
	});

	it("hides all of them, or shows them once none does", async () => {
		await setUp();
		fireEvent.keyDown(option("All groups2 of 3"), { key: "ArrowDown" });
		const hide = button("Hide all 2 US groups");
		expect(hide.querySelector("svg")).toHaveClass("lucide-eye-off");
		await press(hide);
		expect(lastSaved()).toEqual(choicesFor([US_NEWS], true));
		const show = button("Show all 2 US groups");
		expect(show.querySelector("svg")).toHaveClass("lucide-eye");
		await press(show);
		expect(lastSaved()).toEqual(choicesFor([US_NEWS, US_KIDS], false));
		fireEvent.keyDown(option("US2 of 2"), { key: "ArrowUp" });
		await press(button("Hide all 3 groups"));
		expect(screen.getByRole("status")).toHaveTextContent("0 of 3 show");
	});

	it("leaves the prefixes out when no groups share one", async () => {
		await setUp([US_NEWS, XMAS]);
		expect(screen.queryByRole("listbox", { name: "Starts with" })).toBeNull();
		expect(rows("Groups")).toHaveLength(2);
	});

	it("picks another provider, and starts at the top of its groups", async () => {
		providers.list.push({ id: "p2", name: "Backup" });
		await setUp([US_NEWS, US_KIDS, OTHER]);
		fireEvent.keyDown(option("All groups1 of 2"), { key: "ArrowDown" });
		fireEvent.keyDown(option("US| News1,200"), { key: "ArrowDown" });
		expect(option("US| Kids20")).toHaveAttribute("aria-selected", "true");
		await press(button("ProviderMain"));
		const panel = screen.getByRole("dialog", { name: "Provider" });
		fireEvent.keyDown(within(panel).getByRole("option", { selected: true }), {
			key: "Escape",
		});
		expect(screen.queryByRole("dialog", { name: "Provider" })).toBeNull();
		expect(rows("Groups")).toHaveLength(2);
		await press(button("ProviderMain"));
		await press(option("Backup"));
		expect(screen.queryByRole("dialog", { name: "Provider" })).toBeNull();
		expect(rows("Groups")).toEqual(["NL| Nieuws10"]);
		expect(screen.getByText("New groups are the ones Backup adds later.")).toBeInTheDocument();
		await press(button("ProviderBackup"));
		await press(option("Main"));
		expect(option("All groups1 of 2")).toHaveAttribute("aria-selected", "true");
		expect(option("US| News1,200")).toHaveAttribute("aria-selected", "true");
	});

	it("turns hiding new groups on and off", async () => {
		await setUp();
		await press(button("New groupsShow"));
		expect(setHideNewGroups).toHaveBeenLastCalledWith("p1", true);
		await press(button("New groupsHide"));
		expect(setHideNewGroups).toHaveBeenLastCalledWith("p1", false);
		expect(button("New groupsShow")).toBeInTheDocument();
	});

	it("says when a change fails", async () => {
		await setUp();
		expect(screen.queryByRole("alert")).toBeNull();
		vi.mocked(chooseGroups).mockRejectedValue("locked");
		await press(button("Hide all 3 groups"));
		expect(await screen.findByText("That didn't work. Try again.")).toBeInTheDocument();
	});

	it("closes on Back", async () => {
		await setUp();
		fireEvent.keyDown(document.activeElement!, { key: "Escape" });
		expect(onClose).toHaveBeenCalledOnce();
	});
});

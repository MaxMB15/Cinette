// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GroupSorting } from "@/hooks/useSortedGroups";
import { channelsQuery } from "@/lib/queries";
import { groupSortPicks } from "@/lib/group-sort";
import type { Category } from "@/lib/types";
import { makeChannel } from "@/test/channel-fixtures";
import { deferred } from "@/test/deferred";
import { choicesFor, makeGroup } from "@/test/group-fixtures";
import { createTestQueryClient, wrapperFor } from "@/test/query";

vi.mock("@/hooks/useChannels", () => ({
	useChannels: () => ({ providers: [{ id: "p1", name: "Main" }], initialized: true }),
	useProviderIds: () => ["p1"],
}));
vi.mock("@/lib/tauri", () => ({
	getGroupOrder: vi.fn(async () => []),
	getGroupChoices: vi.fn(),
	chooseGroups: vi.fn(),
}));

import { chooseGroups, getGroupChoices } from "@/lib/tauri";
import { ALL_GROUPS } from "./TvGroups";
import { useTvGroupTools } from "./TvGroupTools";

const NAMES = ["US| News", "US| Kids", "Christmas"];
const SAVED = NAMES.map((name) => makeGroup(name));
const ALL: Category = { id: ALL_GROUPS, name: "All channels", channelCount: 30 };
const category = (name: string): Category => ({ id: name, name, channelCount: 10 });
const sorting: GroupSorting = { sort: "largest", picks: groupSortPicks(true) };

/** A page whose groups are the channels', with the cursor on the group it says. */
const Page = ({ names, start, all = ALL }: { names: string[]; start: string; all?: Category }) => {
	const [at, setAt] = useState(start);
	const groups = [all, ...names.map(category)];
	const tools = useTvGroupTools({
		contentType: "live",
		groups,
		group: groups.find((g) => g.id === at) ?? all,
		sorting,
		onGoTo: setAt,
	});
	return (
		<>
			<p>{`On ${at === ALL_GROUPS ? "all" : at}`}</p>
			{tools.buttons}
			<button onClick={tools.openMenu}>Menu key</button>
			{tools.empty ?? <p>Page</p>}
			{tools.panels}
		</>
	);
};

const client = () => {
	const made = createTestQueryClient();
	made.setQueryData(
		channelsQuery().queryKey,
		NAMES.map((name) => makeChannel({ id: `p1-${name}`, groupTitle: name }))
	);
	return made;
};
const setUp = (start = "US| News", names = NAMES, all = ALL) =>
	render(<Page names={names} start={start} all={all} />, { wrapper: wrapperFor(client()) });

const button = (name: string) => screen.getByRole("button", { name });
const press = async (el: HTMLElement) => {
	fireEvent.click(el);
	await act(async () => {});
};
const menu = async () => {
	await press(button("Menu key"));
	return within(screen.getByRole("listbox", { name: "What to do" }));
};
const rows = async () => (await menu()).getAllByRole("option").map((row) => row.textContent);
const pick = async (name: string | RegExp) => press((await menu()).getByRole("option", { name }));
const lastSaved = () => vi.mocked(chooseGroups).mock.lastCall?.[0];

describe("useTvGroupTools", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		localStorage.clear();
		vi.mocked(getGroupChoices).mockResolvedValue({ groups: SAVED, hidingNew: [] });
		vi.mocked(chooseGroups).mockResolvedValue(undefined);
	});
	afterEach(cleanup);

	it("offers what there is to do with a group, hiding it first", async () => {
		setUp();
		expect(await rows()).toEqual([
			"Hide this group",
			"Hide all 2 US groups",
			"Show only this groupHides 2 other groups",
			"Choose groups",
			"Sort groupsLargest first",
		]);
		expect(screen.getByRole("dialog", { name: "US| News" })).toHaveTextContent("10 channels");
		const [hideRow, , onlyRow] = screen.getAllByRole("option");
		expect(hideRow).toHaveAttribute("aria-selected", "true");
		expect(hideRow.querySelectorAll("p")).toHaveLength(1);
		expect(onlyRow.querySelectorAll("p")).toHaveLength(2);
	});

	it("has no prefix to hide for a group that's alone with its own", async () => {
		setUp("Christmas");
		expect(await rows()).not.toContainEqual(expect.stringMatching(/^Hide all/));
	});

	it("has no prefix to hide when every group has it", async () => {
		setUp("US| News", ["US| News", "US| Kids"]);
		expect(await rows()).toEqual([
			"Hide this group",
			"Show only this groupHides 1 other group",
			"Choose groups",
			"Sort groupsLargest first",
		]);
	});

	it("can only hide the one group that's left", async () => {
		setUp("Christmas", ["Christmas"]);
		expect(await rows()).toEqual([
			"Hide this group",
			"Choose groups",
			"Sort groupsLargest first",
		]);
	});

	it("only chooses and sorts from the one with everything", async () => {
		setUp(ALL_GROUPS);
		expect(await rows()).toEqual(["Choose groups", "Sort groupsLargest first"]);
	});

	it("hides a group, goes on to the next, and says so", async () => {
		setUp();
		await pick("Hide this group");
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(screen.getByText("On US| Kids")).toBeInTheDocument();
		expect(screen.getByRole("status")).toHaveTextContent("US| News is hidden");
		expect(lastSaved()).toEqual(choicesFor([SAVED[0]], true));
	});

	it("goes back to the group before the last one when that's hidden", async () => {
		setUp("Christmas");
		await pick("Hide this group");
		expect(screen.getByText("On US| Kids")).toBeInTheDocument();
	});

	it("hides every group with the prefix", async () => {
		setUp();
		await pick("Hide all 2 US groups");
		expect(screen.getByText("On Christmas")).toBeInTheDocument();
		expect(screen.getByRole("status")).toHaveTextContent("2 US groups are hidden");
		expect(lastSaved()).toEqual(choicesFor(SAVED.slice(0, 2), true));
	});

	it("shows only one group, and stays on it", async () => {
		setUp("US| Kids");
		await pick(/^Show only this group/);
		expect(screen.getByText("On US| Kids")).toBeInTheDocument();
		expect(screen.getByRole("status")).toHaveTextContent("2 other groups are hidden");
		expect(lastSaved()).toEqual(choicesFor([SAVED[0], SAVED[2]], true));
		cleanup();
		setUp("US| News", ["US| News", "US| Kids"]);
		await pick(/^Show only this group/);
		expect(screen.getByRole("status")).toHaveTextContent("1 other group is hidden");
	});

	it("takes it back from the notice, on the group it was on", async () => {
		setUp();
		await pick("Hide this group");
		await press(button("Undo"));
		expect(lastSaved()).toEqual(choicesFor([SAVED[0]], false));
		expect(screen.getByText("On US| News")).toBeInTheDocument();
		expect(screen.queryByRole("status")).toBeNull();
	});

	it("takes it back from the menu, which the notice doesn't cover", async () => {
		setUp();
		await pick("Hide this group");
		expect(await rows()).toContain("UndoUS| News is hidden");
		expect(screen.queryByRole("status")).toBeNull();
		await press(screen.getByRole("option", { name: /^Undo/ }));
		expect(lastSaved()).toEqual(choicesFor([SAVED[0]], false));
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("says when hiding fails, with nothing to undo", async () => {
		vi.mocked(chooseGroups).mockRejectedValue("locked");
		setUp();
		await pick("Hide this group");
		await waitFor(() =>
			expect(screen.getByRole("status")).toHaveTextContent("Couldn't hide them. Try again.")
		);
		expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
		expect(await rows()).not.toContainEqual(expect.stringMatching(/^Undo/));
	});

	it("says when showing them again fails", async () => {
		setUp();
		await pick("Hide this group");
		vi.mocked(chooseGroups).mockRejectedValue("locked");
		await press(button("Undo"));
		await waitFor(() =>
			expect(screen.getByRole("status")).toHaveTextContent("Couldn't show them again.")
		);
	});

	it("sorts from the menu and from the header", async () => {
		setUp();
		await pick(/^Sort groups/);
		await press(screen.getByRole("option", { name: "A to Z" }));
		expect(screen.queryByRole("dialog")).toBeNull();
		await press(button("Sort groups: Largest first"));
		expect(screen.getByRole("dialog", { name: "Sort groups" })).toBeInTheDocument();
	});

	it("chooses from the menu and from the header, and drops the notice", async () => {
		setUp();
		await pick("Hide this group");
		await pick("Choose groups");
		expect(screen.getByRole("dialog", { name: "Choose groups" })).toBeInTheDocument();
		fireEvent.keyDown(document.activeElement!, { key: "Escape" });
		expect(screen.queryByRole("status")).toBeNull();
		await press(button("Choose groups"));
		expect(screen.getByRole("dialog", { name: "Choose groups" })).toBeInTheDocument();
	});

	it("has no order to pick for one group", () => {
		setUp("Christmas", ["Christmas"]);
		expect(screen.queryByRole("button", { name: /^Sort groups/ })).toBeNull();
		expect(button("Choose groups")).toBeInTheDocument();
	});

	describe("without anything to show", () => {
		const nothing = { ...ALL, channelCount: 0 };

		it("says every group is hidden, and offers to choose", async () => {
			vi.mocked(getGroupChoices).mockResolvedValue({
				groups: [makeGroup("News", { hidden: true })],
				hidingNew: [],
			});
			setUp(ALL_GROUPS, [], nothing);
			expect(await screen.findByText("Every group here is hidden")).toBeInTheDocument();
			expect(screen.queryByText("Page")).toBeNull();
			const [, inPage] = screen.getAllByRole("button", { name: "Choose groups" });
			await press(inPage);
			expect(screen.getByRole("dialog", { name: "Choose groups" })).toBeInTheDocument();
		});

		it("doesn't wait for anything but the channels", async () => {
			vi.mocked(getGroupChoices).mockResolvedValue({
				groups: [makeGroup("News", { hidden: true })],
				hidingNew: [],
			});
			const busy = client();
			void busy.prefetchQuery({
				queryKey: [...channelsQuery().queryKey, "other"],
				queryFn: () => new Promise(() => {}),
			});
			render(<Page names={[]} start={ALL_GROUPS} all={nothing} />, {
				wrapper: wrapperFor(busy),
			});
			expect(await screen.findByText("Every group here is hidden")).toBeInTheDocument();
		});

		it("shows the page when only another kind has hidden groups", async () => {
			const answer = deferred<Awaited<ReturnType<typeof getGroupChoices>>>();
			vi.mocked(getGroupChoices).mockReturnValue(answer.promise);
			setUp(ALL_GROUPS, [], nothing);
			await act(async () =>
				answer.resolve({
					groups: [makeGroup("Films", { contentType: "movie", hidden: true })],
					hidingNew: [],
				})
			);
			expect(screen.getByText("Page")).toBeInTheDocument();
		});
	});

	it("doesn't count the groups while there's something to show", () => {
		setUp();
		expect(getGroupChoices).not.toHaveBeenCalled();
	});
});

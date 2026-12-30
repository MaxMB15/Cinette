// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { channelsQuery } from "@/lib/queries";
import { groupSortPicks } from "@/lib/group-sort";
import { readGroupSort } from "@/lib/player-prefs";
import type { Category, ContentKind } from "@/lib/types";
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
import { HIDDEN_LIFE } from "@/hooks/useHideGroups";
import { useTvGroupTools } from "./TvGroupTools";

const NAMES = ["US| News", "US| Kids", "Christmas"];
const SAVED = NAMES.map((name) => makeGroup(name));
const ALL: Category = { id: ALL_GROUPS, name: "All channels", channelCount: 30 };
const category = (name: string): Category => ({ id: name, name, channelCount: 10 });
const sortPicks = groupSortPicks("size", true);

/** A page whose groups are the channels', with the cursor on the group it says. */
const Page = ({
	names,
	start,
	all = ALL,
	kind = "live",
}: {
	names: string[];
	start: string;
	all?: Category;
	kind?: ContentKind;
}) => {
	const [at, setAt] = useState(start);
	const groups = [all, ...names.map(category)];
	const tools = useTvGroupTools({
		contentType: kind,
		groups,
		group: groups.find((g) => g.id === at) ?? all,
		sortPicks,
		onGoTo: setAt,
	});
	const { hidden } = tools;
	return (
		<>
			<p>{`On ${at === ALL_GROUPS ? "all" : at}`}</p>
			{hidden && (
				<div role="note">
					{`${hidden.text}, at ${hidden.at}${hidden.active ? ", under the cursor" : ""}`}
					<button onClick={hidden.undo}>Undo</button>
					<button onClick={() => hidden.onActiveChange(true)}>Reach</button>
					<button onClick={() => hidden.onActiveChange(false)}>Leave</button>
				</div>
			)}
			<p>{tools.useful ? "Groups" : "No groups"}</p>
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
	return within(screen.getByRole("dialog"));
};
const rows = async () => (await menu()).getAllByRole("button").map((row) => row.textContent);
const pick = async (name: string | RegExp) => press((await menu()).getByRole("button", { name }));
const hiddenRow = () => screen.queryByRole("note")?.firstChild?.textContent;
const SORTS = ["SizeLargest first", "NameA to Z", "ProviderAs listed"];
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
			"Hide every US group2",
			"Show only this group",
			"Choose groups3",
			...SORTS,
		]);
		expect(screen.getByRole("dialog", { name: "US| News" })).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Hide this group" })).toHaveFocus();
	});

	it("counts the shows a group holds", async () => {
		render(<Page names={["Drama"]} start="Drama" kind="series" />, {
			wrapper: wrapperFor(client()),
		});
		await menu();
		expect(screen.getByRole("dialog", { name: "Drama" })).toHaveTextContent("10 shows");
	});

	it("has no prefix to hide for a group that's alone with its own", async () => {
		setUp("Christmas");
		expect(await rows()).not.toContainEqual(expect.stringMatching(/^Hide every/));
	});

	it("has no prefix to hide when every group has it", async () => {
		setUp("US| News", ["US| News", "US| Kids"]);
		expect(await rows()).toEqual([
			"Hide this group",
			"Show only this group",
			"Choose groups2",
			...SORTS,
		]);
	});

	it("can only hide the one group that's left, which has no order", async () => {
		setUp("Christmas", ["Christmas"]);
		expect(await rows()).toEqual(["Hide this group", "Choose groups1"]);
		expect(screen.queryByText("Sort by")).toBeNull();
	});

	it("only chooses and sorts from the one with everything", async () => {
		setUp(ALL_GROUPS);
		expect(await rows()).toEqual(["Choose groups3", ...SORTS]);
	});

	it("hides a group, goes on to the next, and leaves a row in its place", async () => {
		setUp();
		await pick("Hide this group");
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(screen.getByText("On US| Kids")).toBeInTheDocument();
		expect(hiddenRow()).toBe("US| News, at 1");
		expect(screen.queryByRole("status")).toBeNull();
		expect(lastSaved()).toEqual(choicesFor([SAVED[0]], true));
	});

	it("goes back to the group before the last one when that's hidden", async () => {
		setUp("Christmas");
		await pick("Hide this group");
		expect(screen.getByText("On US| Kids")).toBeInTheDocument();
		expect(hiddenRow()).toBe("Christmas, at 3");
	});

	it("hides every group with the prefix", async () => {
		setUp("US| Kids");
		await pick(/^Hide every US group/);
		expect(screen.getByText("On Christmas")).toBeInTheDocument();
		expect(hiddenRow()).toBe("2 US groups, at 1");
		expect(lastSaved()).toEqual(choicesFor(SAVED.slice(0, 2), true));
	});

	it("shows only one group, and stays on it", async () => {
		setUp("US| Kids");
		await pick("Show only this group");
		expect(screen.getByText("On US| Kids")).toBeInTheDocument();
		expect(hiddenRow()).toBe("2 other groups, at 1");
		expect(lastSaved()).toEqual(choicesFor([SAVED[0], SAVED[2]], true));
		cleanup();
		setUp("US| News", ["US| News", "US| Kids"]);
		await pick("Show only this group");
		expect(hiddenRow()).toBe("1 other group, at 1");
	});

	it("takes it back from the row, on the group it was on", async () => {
		setUp();
		await pick("Hide this group");
		await press(button("Undo"));
		expect(lastSaved()).toEqual(choicesFor([SAVED[0]], false));
		expect(screen.getByText("On US| News")).toBeInTheDocument();
		expect(hiddenRow()).toBeUndefined();
	});

	describe("the row of what was hidden", () => {
		beforeEach(() => vi.useFakeTimers());
		afterEach(() => vi.useRealTimers());
		const wait = (ms: number) => act(async () => void vi.advanceTimersByTime(ms));

		it("goes after a while, and waits as long again once the cursor reaches it", async () => {
			setUp();
			await pick("Hide this group");
			await wait(HIDDEN_LIFE - 1);
			await press(button("Reach"));
			expect(hiddenRow()).toBe("US| News, at 1, under the cursor");
			await wait(HIDDEN_LIFE - 1);
			expect(hiddenRow()).toBeDefined();
			await wait(1);
			expect(hiddenRow()).toBeUndefined();
		});

		it("doesn't wait longer while the cursor only moves over the groups", async () => {
			setUp();
			await pick("Hide this group");
			await wait(HIDDEN_LIFE - 1);
			await press(button("Leave"));
			await wait(1);
			expect(hiddenRow()).toBeUndefined();
		});

		it("starts away from the cursor each time", async () => {
			setUp();
			await pick("Hide this group");
			await press(button("Reach"));
			await pick("Hide this group");
			expect(hiddenRow()).toBe("US| Kids, at 2");
		});
	});

	it("says when hiding fails, with nothing to undo", async () => {
		vi.mocked(chooseGroups).mockRejectedValue("locked");
		setUp();
		await pick("Hide this group");
		await waitFor(() =>
			expect(screen.getByRole("status")).toHaveTextContent("Couldn't hide them. Try again.")
		);
		expect(hiddenRow()).toBeUndefined();
	});

	it("says so for as long as any notice, not only as long as the row", async () => {
		vi.mocked(chooseGroups).mockRejectedValue("locked");
		vi.useFakeTimers();
		setUp();
		await pick("Hide this group");
		act(() => void vi.advanceTimersByTime(HIDDEN_LIFE));
		expect(screen.getByRole("status")).toHaveTextContent("Couldn't hide them.");
		vi.useRealTimers();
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

	it("sorts from the menu, which stays open to sort again", async () => {
		setUp();
		await pick("NameA to Z");
		expect(readGroupSort()).toBe("name");
		expect(screen.getByRole("dialog", { name: "US| News" })).toBeInTheDocument();
		const size = button("SizeLargest first");
		expect(size).toHaveAttribute("aria-pressed", "true");
		expect(size).toHaveClass("bg-primary/16");
		expect(size.querySelector("svg")).not.toHaveClass("rotate-180");
		expect(button("NameA to Z")).toHaveAttribute("aria-pressed", "false");
		expect(button("NameA to Z").querySelector("svg")).toBeNull();
		fireEvent.click(size);
		expect(readGroupSort()).toBe("size-reversed");
	});

	it("points the current one's arrow the way it goes", async () => {
		sortPicks.splice(0, 3, ...groupSortPicks("size-reversed", true));
		setUp();
		await menu();
		const arrow = button("SizeSmallest first").querySelector("svg");
		sortPicks.splice(0, 3, ...groupSortPicks("size", true));
		expect(arrow).toHaveClass("rotate-180");
	});

	it("chooses from the menu, and drops the row", async () => {
		setUp();
		await pick("Hide this group");
		await pick(/^Choose groups/);
		expect(screen.getByRole("dialog", { name: "Choose groups" })).toBeInTheDocument();
		expect(hiddenRow()).toBeUndefined();
		fireEvent.keyDown(document.activeElement!, { key: "Escape" });
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("needs the groups for more than one, or for what's hidden", async () => {
		setUp();
		expect(screen.getByText("Groups")).toBeInTheDocument();
		cleanup();
		setUp("Christmas", ["Christmas"]);
		expect(screen.getByText("No groups")).toBeInTheDocument();
		cleanup();
		// The way back is there before the choices are.
		vi.mocked(getGroupChoices).mockReturnValue(new Promise(() => {}));
		setUp("Christmas", ["Christmas"]);
		await pick("Hide this group");
		expect(hiddenRow()).toBeDefined();
		expect(screen.getByText("Groups")).toBeInTheDocument();
		cleanup();
		vi.mocked(getGroupChoices).mockResolvedValue({
			groups: [makeGroup("News", { hidden: true })],
			hidingNew: [],
		});
		setUp("Christmas", ["Christmas"]);
		expect(await screen.findByText("Groups")).toBeInTheDocument();
		expect(screen.getByText("Page")).toBeInTheDocument();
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
			expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
			await press(button("Choose groups"));
			expect(screen.getByRole("dialog", { name: "Choose groups" })).toBeInTheDocument();
		});

		it("takes back hiding the last group there", async () => {
			vi.mocked(getGroupChoices).mockResolvedValue({ groups: SAVED, hidingNew: [] });
			const view = setUp("US| News", ["US| News"]);
			await pick("Hide this group");
			view.rerender(<Page names={[]} start={ALL_GROUPS} all={nothing} />);
			expect(await screen.findByText("Every group here is hidden")).toBeInTheDocument();
			const [, inPage] = screen.getAllByRole("button", { name: "Undo" });
			await press(inPage);
			expect(lastSaved()).toEqual(choicesFor([SAVED[0]], false));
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

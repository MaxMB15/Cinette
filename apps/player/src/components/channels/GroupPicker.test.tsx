// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { channelsQuery } from "@/lib/queries";
import type { ProviderGroup } from "@/lib/types";
import { makeChannel } from "@/test/channel-fixtures";
import { choicesFor, makeGroup } from "@/test/group-fixtures";
import { createTestQueryClient, wrapperFor } from "@/test/query";

const providers = vi.hoisted(() => ({ list: [] as { id: string; name: string }[] }));
vi.mock("@/hooks/useChannels", () => ({
	useChannels: () => ({ providers: providers.list }),
	useProviderIds: () => providers.list.map((p) => p.id),
}));
vi.mock("@/lib/tauri", () => ({
	getAllChannels: vi.fn(),
	getGroupOrder: vi.fn(async () => []),
	getGroupChoices: vi.fn(),
	chooseGroups: vi.fn(),
	setHideNewGroups: vi.fn(),
}));

import { chooseGroups, getGroupChoices, setHideNewGroups } from "@/lib/tauri";
import { GroupPicker } from "./GroupPicker";

const US_NEWS = makeGroup("US| News", { channelCount: 30 });
const US_KIDS = makeGroup("US| Kids", { channelCount: 20, hidden: true });
const CHRISTMAS = makeGroup("Christmas", { channelCount: 5 });
const PLAIN = makeGroup("", { channelCount: 1 });
const FILMS = makeGroup("Films", { contentType: "movie", channelCount: 7 });
const OTHER = makeGroup("NL| Nieuws", { providerId: "p2" });
const GROUPS = [US_NEWS, US_KIDS, CHRISTMAS, PLAIN, FILMS, OTHER];

const onClose = vi.fn();
const setUp = async (groups: ProviderGroup[] = GROUPS, client = createTestQueryClient()) => {
	vi.mocked(getGroupChoices).mockResolvedValue({ groups, hidingNew: [] });
	const view = render(<GroupPicker kind="live" onClose={onClose} />, {
		wrapper: wrapperFor(client),
	});
	await waitFor(() => expect(screen.queryByText("Loading the groups")).toBeNull());
	return view;
};

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const press = async (name: string | RegExp) => {
	fireEvent.click(button(name));
	await act(async () => {});
};
const shown = () =>
	screen
		.getAllByRole("switch")
		.map(
			(row) =>
				`${row.getAttribute("aria-checked") === "true" ? "+" : "-"} ${row.firstElementChild!.textContent}`
		);
const toggle = (name: string) =>
	fireEvent.click(
		screen.getAllByRole("switch").find((row) => row.firstElementChild!.textContent === name)!
	);
const saved = () => vi.mocked(chooseGroups).mock.calls.map(([choices]) => choices);

describe("GroupPicker", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		localStorage.clear();
		vi.mocked(chooseGroups).mockResolvedValue(undefined);
		vi.mocked(setHideNewGroups).mockResolvedValue(undefined);
		providers.list = [
			{ id: "p0", name: "Empty" },
			{ id: "p1", name: "Main" },
			{ id: "p2", name: "Backup" },
		];
		// jsdom does no layout, and the list draws only the rows that fit.
		vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(600);
		vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(600);
	});
	afterEach(() => {
		cleanup();
		vi.restoreAllMocks();
	});

	it("lists the first provider's groups of the kind, with what shows", async () => {
		await setUp();
		expect(shown()).toEqual(["+ US| News", "- US| Kids", "+ Christmas", "+ No group"]);
		expect(screen.getByRole("status")).toHaveTextContent("3 of 4 show. Favorites always do.");
		const [news, kids] = screen.getAllByRole("switch");
		expect(news).toHaveTextContent("US| News30");
		expect(news.querySelector("svg")).toHaveClass("lucide-eye");
		expect(news).not.toHaveClass("text-foreground/45");
		expect(kids.querySelector("svg")).toHaveClass("lucide-eye-off");
		expect(kids).toHaveClass("text-foreground/45");
	});

	it("says the groups load until they're there", async () => {
		vi.mocked(getGroupChoices).mockReturnValue(new Promise(() => {}));
		render(<GroupPicker kind="live" onClose={onClose} />, { wrapper: wrapperFor() });
		expect(screen.getByRole("status")).toHaveTextContent("Loading the groups");
		expect(screen.queryByText("No groups here")).toBeNull();
		expect(screen.getByRole("textbox")).toHaveValue("");
	});

	it("hides and shows one group", async () => {
		await setUp();
		toggle("US| News");
		toggle("US| Kids");
		await act(async () => {});
		expect(shown().slice(0, 2)).toEqual(["- US| News", "+ US| Kids"]);
		expect(saved()).toEqual([choicesFor([US_NEWS], true), choicesFor([US_KIDS], false)]);
	});

	it("shows only one group", async () => {
		await setUp();
		await press("Show only US| Kids");
		expect(shown()).toEqual(["- US| News", "+ US| Kids", "- Christmas", "- No group"]);
		expect(saved()).toEqual([
			choicesFor([US_NEWS, CHRISTMAS, PLAIN], true),
			choicesFor([US_KIDS], false),
		]);
	});

	it("leaves the one group alone that shows already", async () => {
		await setUp();
		await press("Show only US| News");
		expect(saved()).toEqual([choicesFor([CHRISTMAS, PLAIN], true), []]);
	});

	it("narrows the list to a prefix, and one button hides or shows what's listed", async () => {
		await setUp();
		expect(button("All groups3 of 4")).toHaveAttribute("aria-pressed", "true");
		expect(button("Other2 of 2")).toHaveAttribute("aria-pressed", "false");
		await press("US1 of 2");
		expect(button("US1 of 2")).toHaveAttribute("aria-pressed", "true");
		expect(button("US1 of 2")).toHaveClass("bg-primary");
		expect(button("All groups3 of 4")).not.toHaveClass("bg-primary");
		expect(shown()).toEqual(["+ US| News", "- US| Kids"]);
		expect(button("Hide all 2 US groups").querySelector("svg")).toHaveClass("lucide-eye-off");
		await press("Hide all 2 US groups");
		expect(saved()).toEqual([choicesFor([US_NEWS], true)]);
		expect(button("Show all 2 US groups").querySelector("svg")).toHaveClass("lucide-eye");
		await press("Show all 2 US groups");
		expect(saved()[1]).toEqual(choicesFor([US_NEWS, US_KIDS], false));
		await press("All groups4 of 4");
		expect(shown()).toHaveLength(4);
	});

	it("finds groups by name among them, and says when there are none", async () => {
		await setUp();
		const find = (text: string) =>
			fireEvent.change(screen.getByRole("textbox", { name: "Find a group" }), {
				target: { value: text },
			});
		find("kids");
		expect(shown()).toEqual(["- US| Kids"]);
		await press("Show all 1 found");
		expect(saved()).toEqual([choicesFor([US_KIDS], false)]);
		await press("Other2 of 2");
		expect(screen.getByText('No group is called "kids"')).toBeInTheDocument();
		await press("All groups4 of 4");
		find(" zzzz ");
		expect(screen.getByText('No group is called "zzzz"')).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: /found$/ })).toBeNull();
		find("  ");
		expect(shown()).toHaveLength(4);
		expect(button("Hide all 4 groups")).toBeInTheDocument();
	});

	it("has no column of prefixes when no groups share one, and says when there are no groups", async () => {
		await setUp([US_NEWS, CHRISTMAS]);
		expect(screen.queryByRole("group", { name: "Starts with" })).toBeNull();
		cleanup();
		await setUp([FILMS]);
		expect(screen.getByText("No groups here")).toBeInTheDocument();
		fireEvent.change(screen.getByRole("textbox"), { target: { value: "  " } });
		expect(screen.getByText("No groups here")).toBeInTheDocument();
	});

	it("goes to another provider that has groups, with the filters off", async () => {
		await setUp([
			...GROUPS,
			makeGroup("NL| Sport", { providerId: "p2" }),
			makeGroup("Extra", { providerId: "p2" }),
		]);
		await press("US1 of 2");
		fireEvent.change(screen.getByRole("textbox"), { target: { value: "News" } });
		fireEvent.click(button("Provider"));
		const list = screen.getByRole("listbox", { name: "Provider" });
		expect(
			within(list)
				.getAllByRole("option")
				.map((o) => o.textContent)
		).toEqual(["Main", "Backup"]);
		fireEvent.click(within(list).getByRole("option", { name: "Backup" }));
		expect(button("All groups3 of 3")).toHaveAttribute("aria-pressed", "true");
		expect(shown()).toHaveLength(3);
		expect(screen.getByRole("textbox")).toHaveValue("");
		await press("Hide");
		expect(setHideNewGroups).toHaveBeenCalledExactlyOnceWith("p2", true);
	});

	it("has no provider to pick with only one", async () => {
		await setUp([US_NEWS]);
		expect(screen.queryByRole("button", { name: "Provider" })).toBeNull();
	});

	it("hides the groups that come later, or not", async () => {
		await setUp();
		const group = screen.getByRole("group", { name: "New groups from Main" });
		const pressed = () => within(group).getByRole("button", { pressed: true }).textContent;
		expect(pressed()).toBe("Show");
		await press("Hide");
		expect(setHideNewGroups).toHaveBeenLastCalledWith("p1", true);
		expect(pressed()).toBe("Hide");
		await press("Show");
		expect(setHideNewGroups).toHaveBeenLastCalledWith("p1", false);
		expect(pressed()).toBe("Show");
	});

	it("shows a provider's new groups when only another one hides them", async () => {
		vi.mocked(getGroupChoices).mockResolvedValue({ groups: GROUPS, hidingNew: ["p2"] });
		render(<GroupPicker kind="live" onClose={onClose} />, { wrapper: wrapperFor() });
		await screen.findByText("New groups from Main");
		expect(button("Show")).toHaveAttribute("aria-pressed", "true");
	});

	it("leaves the other providers as they are", async () => {
		vi.mocked(getGroupChoices).mockResolvedValue({ groups: GROUPS, hidingNew: ["p2", "p1"] });
		render(<GroupPicker kind="live" onClose={onClose} />, { wrapper: wrapperFor() });
		await waitFor(() => expect(button("Hide")).toHaveAttribute("aria-pressed", "true"));
		await press("Show");
		fireEvent.click(button("Provider"));
		fireEvent.click(screen.getByRole("option", { name: "Backup" }));
		expect(button("Hide")).toHaveAttribute("aria-pressed", "true");
	});

	it("says when a change fails, until one works", async () => {
		await setUp();
		vi.mocked(chooseGroups).mockRejectedValueOnce("locked");
		toggle("US| News");
		await waitFor(() =>
			expect(screen.getByRole("status")).toHaveTextContent("That didn't work. Try again.")
		);
		await waitFor(() => expect(shown()[0]).toBe("+ US| News"));
		toggle("US| News");
		await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("2 of 4 show"));
	});

	it("says when the groups can't load", async () => {
		vi.mocked(getGroupChoices).mockRejectedValue("locked");
		render(<GroupPicker kind="live" onClose={onClose} />, { wrapper: wrapperFor() });
		await waitFor(() =>
			expect(screen.getByRole("status")).toHaveTextContent("That didn't work. Try again.")
		);
	});

	it("leaves the hidden groups out of the channels once it closes", async () => {
		const client = createTestQueryClient();
		const news = makeChannel({ id: "p1-a", groupTitle: "US| News" });
		const kept = makeChannel({ id: "p2-a", groupTitle: "US| News" });
		client.setQueryData(channelsQuery().queryKey, [news, kept]);
		const view = await setUp(GROUPS, client);
		toggle("US| News");
		await act(async () => {});
		expect(client.getQueryData(channelsQuery().queryKey)).toHaveLength(2);
		// A phone's is beside the title, and a computer's at the foot.
		const [phone, computer] = screen.getAllByRole("button", { name: "Done" });
		expect(phone).toHaveClass("sm:hidden");
		expect(computer).toHaveClass("max-sm:hidden");
		fireEvent.click(phone);
		fireEvent.click(computer);
		expect(onClose).toHaveBeenCalledTimes(2);
		view.unmount();
		await waitFor(() => expect(client.getQueryData(channelsQuery().queryKey)).toEqual([kept]));
	});
});

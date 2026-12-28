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
		.getAllByRole("checkbox")
		.map(
			(box) =>
				`${(box as HTMLInputElement).checked ? "+" : "-"} ${box.parentElement!.textContent}`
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
		expect(screen.getByRole("status")).toHaveTextContent(
			"3 of 4 groups show, with 36 channels"
		);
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
		fireEvent.click(screen.getByRole("checkbox", { name: "US| News" }));
		fireEvent.click(screen.getByRole("checkbox", { name: "US| Kids" }));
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

	it("narrows the list to a prefix, and all and none go for what's listed", async () => {
		await setUp();
		expect(button("Other 2 of 2")).toHaveAttribute("aria-pressed", "false");
		await press("US 1 of 2");
		expect(shown()).toEqual(["+ US| News", "- US| Kids"]);
		await press("Show all");
		expect(saved()).toEqual([choicesFor([US_KIDS], false)]);
		await press("Hide all");
		expect(saved()[1]).toEqual(choicesFor([US_NEWS, US_KIDS], true));
		// The same prefix again lists them all.
		expect(button("US 0 of 2")).toHaveAttribute("aria-pressed", "true");
		await press("US 0 of 2");
		expect(shown()).toHaveLength(4);
	});

	it("finds groups by name, and says when there are none", async () => {
		await setUp();
		const find = (text: string) =>
			fireEvent.change(screen.getByRole("textbox", { name: "Find a group" }), {
				target: { value: text },
			});
		find("kids");
		expect(shown()).toEqual(["- US| Kids"]);
		find(" zzzz ");
		expect(screen.getByText('No group is called "zzzz"')).toBeInTheDocument();
		find("  ");
		expect(shown()).toHaveLength(4);
	});

	it("goes to another kind, with the filters off", async () => {
		await setUp();
		await press("US 1 of 2");
		fireEvent.change(screen.getByRole("textbox"), { target: { value: "News" } });
		await press("Movies");
		expect(shown()).toEqual(["+ Films"]);
		expect(screen.getByRole("textbox")).toHaveValue("");
		expect(screen.getByRole("status")).toHaveTextContent("1 of 1 group show, with 7 movies");
		// One group has no prefixes to share.
		expect(screen.queryByRole("group", { name: "Starts with" })).toBeNull();
		await press("Live TV");
		expect(shown()).toHaveLength(4);
	});

	it("counts shows, and says when a kind has no groups", async () => {
		await setUp([makeGroup("Drama", { contentType: "series", channelCount: 1 })]);
		expect(screen.getByText("No groups here")).toBeInTheDocument();
		fireEvent.change(screen.getByRole("textbox"), { target: { value: "  " } });
		expect(screen.getByText("No groups here")).toBeInTheDocument();
		await press("Series");
		expect(screen.getByRole("status")).toHaveTextContent("1 of 1 group show, with 1 show");
	});

	it("goes to another provider that has groups", async () => {
		await setUp();
		fireEvent.click(button("Provider"));
		const list = screen.getByRole("listbox", { name: "Provider" });
		expect(
			within(list)
				.getAllByRole("option")
				.map((o) => o.textContent)
		).toEqual(["Main", "Backup"]);
		fireEvent.click(within(list).getByRole("option", { name: "Backup" }));
		expect(shown()).toEqual(["+ NL| Nieuws"]);
		await press("Hide it");
		expect(setHideNewGroups).toHaveBeenCalledExactlyOnceWith("p2", true);
	});

	it("has no provider to pick with only one", async () => {
		await setUp([US_NEWS]);
		expect(screen.queryByRole("button", { name: "Provider" })).toBeNull();
	});

	it("hides the groups that come later, or not", async () => {
		await setUp();
		const group = screen.getByRole("group", { name: "When Main adds a group" });
		const pressed = () => within(group).getByRole("button", { pressed: true }).textContent;
		expect(pressed()).toBe("Show it");
		await press("Hide it");
		expect(setHideNewGroups).toHaveBeenLastCalledWith("p1", true);
		expect(pressed()).toBe("Hide it");
		await press("Show it");
		expect(setHideNewGroups).toHaveBeenLastCalledWith("p1", false);
		expect(pressed()).toBe("Show it");
	});

	it("shows a provider's new groups when only another one hides them", async () => {
		vi.mocked(getGroupChoices).mockResolvedValue({ groups: GROUPS, hidingNew: ["p2"] });
		render(<GroupPicker kind="live" onClose={onClose} />, { wrapper: wrapperFor() });
		await screen.findByText("When Main adds a group");
		expect(button("Show it")).toHaveAttribute("aria-pressed", "true");
	});

	it("leaves the other providers as they are", async () => {
		vi.mocked(getGroupChoices).mockResolvedValue({ groups: GROUPS, hidingNew: ["p2", "p1"] });
		render(<GroupPicker kind="live" onClose={onClose} />, { wrapper: wrapperFor() });
		await waitFor(() => expect(button("Hide it")).toHaveAttribute("aria-pressed", "true"));
		await press("Show it");
		fireEvent.click(button("Provider"));
		fireEvent.click(screen.getByRole("option", { name: "Backup" }));
		expect(button("Hide it")).toHaveAttribute("aria-pressed", "true");
	});

	it("says when a change fails, until one works", async () => {
		await setUp();
		vi.mocked(chooseGroups).mockRejectedValueOnce("locked");
		fireEvent.click(screen.getByRole("checkbox", { name: "US| News" }));
		await waitFor(() =>
			expect(screen.getByRole("status")).toHaveTextContent("That didn't work. Try again.")
		);
		await waitFor(() => expect(shown()[0]).toBe("+ US| News"));
		fireEvent.click(screen.getByRole("checkbox", { name: "US| News" }));
		await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("2 of 4 groups"));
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
		fireEvent.click(screen.getByRole("checkbox", { name: "US| News" }));
		await act(async () => {});
		expect(client.getQueryData(channelsQuery().queryKey)).toHaveLength(2);
		await press("Done");
		expect(onClose).toHaveBeenCalledOnce();
		view.unmount();
		await waitFor(() => expect(client.getQueryData(channelsQuery().queryKey)).toEqual([kept]));
	});
});

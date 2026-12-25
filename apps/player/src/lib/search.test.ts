// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { describe, expect, it, vi } from "vitest";
import { groupsNamed, isNearly, searchByName } from "./search";

const list = (...names: string[]) => names.map((name) => ({ name }));
const search = (items: { name: string }[], text: string, typos?: boolean) =>
	searchByName(items, text, typos).map((item) => item.name);

describe("searchByName", () => {
	const NEWS = list("Sky News", "News 24", "Weather", "Newsround", "Fakenews");

	it("finds nothing for no text, or only spaces", () => {
		expect(search(NEWS, "")).toEqual([]);
		expect(search(NEWS, "   ")).toEqual([]);
	});

	it("puts names that start with the text first, then words that do, then the rest", () => {
		expect(search(NEWS, "news")).toEqual(["News 24", "Newsround", "Sky News", "Fakenews"]);
	});

	it("ignores capitals and the spaces around the text", () => {
		expect(search(list("WEATHER"), "  Weath ")).toEqual(["WEATHER"]);
	});

	it("ignores accents on either side", () => {
		const films = list("Le Fabuleux Destin d'Amélie", "Beyoncé: Homecoming", "Smørrebrød");
		expect(search(films, "amelie")).toEqual(["Le Fabuleux Destin d'Amélie"]);
		expect(search(films, "BEYONCÉ")).toEqual(["Beyoncé: Homecoming"]);
		expect(search(films, "smorrebrod")).toEqual(["Smørrebrød"]);
		expect(search(list("Strasse"), "straße")).toEqual(["Strasse"]);
	});

	it.each([
		["Straße", "strasse"],
		["Ægir", "aegir"],
		["Œuvre", "oeuvre"],
		["Østre", "ostre"],
		["Đakovo", "dakovo"],
		["Eið", "eid"],
		["Þór", "thor"],
		["Łódź", "lodz"],
		["Kadıköy", "kadikoy"],
		["ÉÉ", "ee"],
	])("finds %s by its plain letters", (name, text) => {
		expect(search(list(name), text, false)).toEqual([name]);
	});

	it("puts a word that follows a digit after one that stands apart", () => {
		expect(search(list("24News", "Sky News"), "news")).toEqual(["Sky News", "24News"]);
	});

	it("ignores the spaces around the text without help from typos", () => {
		const names = list("Old Weather", "Weather");
		expect(search(names, " weath ", false)).toEqual(["Weather", "Old Weather"]);
	});

	it("reads each name once for as long as the list is the same", () => {
		const read = vi.fn(() => "Weather");
		const items = [Object.defineProperty({}, "name", { get: read }) as { name: string }];
		searchByName(items, "wea");
		searchByName(items, "ther");
		expect(read).toHaveBeenCalledOnce();
	});

	it("takes the words in any order and past signs and other words", () => {
		const names = list("BBC One HD", "Spider-Man: Far from Home", "BBC Two");
		expect(search(names, "hd bbc")).toEqual(["BBC One HD"]);
		expect(search(names, "spider man home")).toEqual(["Spider-Man: Far from Home"]);
		expect(search(names, "bbc three")).toEqual([]);
	});

	it("puts the whole text before its words apart", () => {
		expect(search(list("Man on a Spider", "The Spider Man"), "spider man")).toEqual([
			"The Spider Man",
			"Man on a Spider",
		]);
	});

	it("finds signs when that's all there is", () => {
		expect(search(list("Canal+", "Canal"), "+")).toEqual(["Canal+"]);
		expect(search(list("Canal"), "+")).toEqual([]);
	});

	it("keeps a name with a line break as one name", () => {
		expect(search(list("Two\nLines", "Second"), "second")).toEqual(["Second"]);
		// The second line still starts a word.
		expect(search(list("Fishlines", "Two\nLines"), "lines")).toEqual([
			"Two\nLines",
			"Fishlines",
		]);
	});

	it("puts typos right only when no name has the text", () => {
		const films = list("Silent Orchard", "Silent Harbor", "The Silence");
		expect(search(films, "silnt orchrd")).toEqual(["Silent Orchard"]);
		expect(search(films, "siletn harbor")).toEqual(["Silent Harbor"]);
		// "silen" is there as it is, so near misses stay out.
		expect(search([...films, { name: "Siren" }], "silen")).toHaveLength(3);
		expect(search(films, "silnt", false)).toEqual([]);
	});

	it("doesn't guess at short words, or at another first letter", () => {
		const names = list("CNN", "Bilent", "Orchard");
		expect(search(names, "cbn")).toEqual([]);
		expect(search(names, "silent")).toEqual([]);
		expect(search(names, "orchard zzzz")).toEqual([]);
	});

	it("searches the same list again after it was searched", () => {
		expect(search(NEWS, "weathr")).toEqual(["Weather"]);
		expect(search(NEWS, "weathr")).toEqual(["Weather"]);
	});

	it("allows one typo from four letters on, and two from eight", () => {
		expect(search(list("News"), "newz")).toEqual(["News"]);
		expect(search(list("Weather"), "wehtaer")).toEqual([]);
		expect(search(list("Broadcast"), "brodcsat")).toEqual(["Broadcast"]);
	});

	it("counts words that hold a shorter match only once", () => {
		const longer = Array.from({ length: 60 }, (_, i) => `Harbor${i + 10}`);
		// "Harbor" stands for all of them, which leaves room for the last.
		const names = [...longer, "Harbor", "Harbinger99"];
		expect(search(list(...names), "harbr")).toEqual(names);
	});

	it("reads no more than fifty words into a typo", () => {
		// No two of these have one another in them.
		const many = list(...Array.from({ length: 60 }, (_, i) => `harb${i + 10}`));
		expect(search(many, "harbxx")).toHaveLength(0);
		expect(search(many, "harxb")).toHaveLength(50);
	});
});

describe("isNearly", () => {
	it("allows one letter too many, too few, wrong or swapped", () => {
		for (const typed of ["orchhard", "orchrd", "orcherd", "orhcard"])
			expect(isNearly(typed, "orchard", 1), typed).toBe(true);
		expect(isNearly("orhcrad", "orchard", 1)).toBe(false);
		expect(isNearly("orhcrad", "orchard", 2)).toBe(true);
	});

	it("counts a swap only when both letters match", () => {
		expect(isNearly("ab", "ca", 1)).toBe(false);
		expect(isNearly("abd", "bcd", 1)).toBe(false);
		expect(isNearly("ab", "ba", 1)).toBe(true);
	});

	it("takes the start of a longer word", () => {
		expect(isNearly("chmap", "championship", 1)).toBe(true);
		expect(isNearly("champ", "championship", 0)).toBe(true);
		expect(isNearly("champs", "cham", 1)).toBe(false);
	});
});

describe("groupsNamed", () => {
	it("filters groups the same way, and keeps all without a search", () => {
		const groups = ["UK| Sports", "FR| Cinéma"];
		expect(groupsNamed(groups, "cinema")).toEqual(["FR| Cinéma"]);
		expect(groupsNamed(groups, "")).toBe(groups);
	});
});

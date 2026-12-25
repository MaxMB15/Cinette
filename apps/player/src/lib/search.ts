// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

/** Letters that don't come apart into a plain letter and an accent. */
const PLAIN: Readonly<Record<string, string>> = {
	ß: "ss",
	æ: "ae",
	œ: "oe",
	ø: "o",
	đ: "d",
	ð: "d",
	þ: "th",
	ł: "l",
	ı: "i",
};

/** Small letters without accents, so "Amélie" compares as "amelie". */
const fold = (text: string): string =>
	text
		.toLowerCase()
		.normalize("NFD")
		.replace(/\p{M}/gu, "")
		.replace(/[ßæœøđðþłı]/g, (letter) => PLAIN[letter]);

/** The words of a text that's already folded. Signs such as hyphens part them. */
const wordsOf = (folded: string): string[] =>
	[...folded.matchAll(/[\p{L}\p{N}]+/gu)].map(([word]) => word);

interface Named {
	readonly name: string;
}

const BEYOND_ASCII = /[^\0-\x7f]/;

/** What a list's names fold to, kept for as long as the list is. */
const foldedLists = new WeakMap<readonly Named[], string[]>();
const foldedNames = (items: readonly Named[]): string[] => {
	let names = foldedLists.get(items);
	if (!names) {
		// A TV stick can have 190,000 names. Making one long text small takes a
		// tenth of the time each name apart does, and few names have accents.
		names = items
			.map((item) => item.name.replaceAll("\n", " "))
			.join("\n")
			.toLowerCase()
			.split("\n")
			.map((name) => (BEYOND_ASCII.test(name) ? fold(name) : name));
		foldedLists.set(items, names);
	}
	return names;
};

/** Every word in a list's names, for finding the ones a typo was meant as. */
const listWords = new WeakMap<readonly Named[], Set<string>>();
const wordsIn = (items: readonly Named[]): Set<string> => {
	let words = listWords.get(items);
	// Stryker disable next-line ConditionalExpression: finding the words again gives the same ones, only slower.
	if (!words) {
		// Most words are in many names, so they're cleaned up once each.
		const parts = new Set(foldedNames(items).join(" ").split(" "));
		words = new Set([...parts].flatMap(wordsOf));
		// Stryker disable next-line CallExpression: without it the words are found again, only slower.
		listWords.set(items, words);
	}
	return words;
};

/** How many typos a word of this length may have. Short words are too alike. */
const typosAllowed = (length: number): number => (length < 4 ? 0 : length < 8 ? 1 : 2);

/**
 * Whether `typed` is `word`, or how it starts, with at most `limit` typos: a
 * letter too many, too few, wrong or swapped with the next.
 */
export const isNearly = (typed: string, word: string, limit: number): boolean => {
	// The usual table of distances, one row for each typed letter.
	// Stryker disable next-line ArrayDeclaration: the first typed letter can't be swapped, so nothing reads this one.
	let before: number[] = [];
	// Stryker disable next-line MethodExpression: more columns than this can't be within the limit, so it only saves time.
	const columns = Math.min(word.length, typed.length + limit) + 1;
	let above = Array.from({ length: columns }, (_, i) => i);
	for (let t = 1; t <= typed.length; t++) {
		const row = [t];
		for (let w = 1; w < above.length; w++) {
			const same = typed[t - 1] === word[w - 1];
			let typos = Math.min(above[w] + 1, row[w - 1] + 1, above[w - 1] + (same ? 0 : 1));
			if (typed[t - 1] === word[w - 2] && typed[t - 2] === word[w - 1])
				typos = Math.min(typos, before[w - 2] + 1);
			row.push(typos);
		}
		if (Math.min(...row) > limit) return false;
		before = above;
		above = row;
	}
	return true;
};

/** The most words one typed word can stand for, which keeps a search short. */
const MAX_MEANT = 50;

/** The `known` words that `typed` may be with a typo, the shortest first. */
const meantAs = (typed: string, known: readonly string[]): string[] => {
	const limit = typosAllowed(typed.length);
	const near = known
		// People rarely get the first letter wrong, and it rules out most.
		.filter((word) => word[0] === typed[0] && isNearly(typed, word, limit))
		.sort((a, b) => a.length - b.length);
	// A name with "orchards" has "orchard" too, so the shorter one finds both.
	const kept: string[] = [];
	for (const word of near) {
		if (kept.length === MAX_MEANT) break;
		if (!kept.some((shorter) => word.includes(shorter))) kept.push(word);
	}
	return kept;
};

/** How well a folded name fits, from 0 for the best, or -1 when it doesn't. */
const rank = (name: string, phrase: string, words: readonly string[]): number => {
	const at = name.indexOf(phrase);
	if (at < 0) return words.every((word) => name.includes(word)) ? 3 : -1;
	if (at === 0) return 0;
	return /[\p{L}\p{N}]/u.test(name[at - 1]) ? 2 : 1;
};

/**
 * The items whose name has the words of `text`, in any order, the best fits
 * first. Accents, capitals and signs such as hyphens don't matter. When no
 * name has them all and `typos` is on, the ones that would with a typo or two
 * put right.
 */
export const searchByName = <T extends Named>(
	items: readonly T[],
	text: string,
	typos = true
): T[] => {
	const phrase = fold(text.trim());
	if (!phrase) return [];
	const words = wordsOf(phrase);
	const names = foldedNames(items);

	const found: T[][] = [[], [], [], []];
	for (let i = 0; i < names.length; i++) {
		const fit = rank(names[i], phrase, words.length > 0 ? words : [phrase]);
		if (fit >= 0) found[fit].push(items[i]);
	}
	const exact = found.flat();
	if (exact.length > 0 || !typos) return exact;
	// Stryker disable next-line ConditionalExpression,ArrowFunction: words too short for a typo find nothing below either, only slower.
	if (words.every((word) => typosAllowed(word.length) === 0)) return exact;

	const known = [...wordsIn(items)];
	const meant = words.map((typed) => meantAs(typed, known));
	return items.filter((_, i) =>
		meant.every((near) => near.some((word) => names[i].includes(word)))
	);
};

/** The groups whose name fits `text`, or all of them without any. */
export const groupsNamed = (groups: string[], text: string): string[] =>
	text
		? searchByName(
				groups.map((name) => ({ name })),
				text
			).map(({ name }) => name)
		: groups;

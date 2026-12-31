// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

/** How long the button says how the copy went, in milliseconds. */
export const COPY_NOTE = 2000;

/**
 * Has `button` copy the text of the element its `data-copy` names. The button
 * is hidden in the page, since it does nothing without this script, and stays
 * hidden where the browser can't copy.
 */
export const setUpCopy = (
	button: HTMLButtonElement,
	clipboard: Pick<Clipboard, "writeText"> | undefined
): void => {
	const source = document.getElementById(button.dataset.copy ?? "");
	if (!source || !clipboard) return;
	const label = button.textContent;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const say = (text: string) => {
		button.textContent = text;
		clearTimeout(timer);
		timer = setTimeout(() => {
			button.textContent = label;
		}, COPY_NOTE);
	};
	button.addEventListener("click", () => {
		clipboard.writeText(source.textContent.trim()).then(
			() => say("Copied"),
			() => say("Couldn't copy")
		);
	});
	button.hidden = false;
};

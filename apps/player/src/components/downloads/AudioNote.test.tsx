// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { makeDownload } from "@/test/channel-fixtures";
import { AudioNote } from "./AudioNote";

afterEach(cleanup);

const missingAudio = { wanted: "nld", kept: "eng" };

it("says which audio a download has instead", () => {
	render(<AudioNote record={makeDownload({ missingAudio })} />);
	expect(screen.getByText("No Dutch audio, kept English")).not.toHaveClass("sr-only");
});

it("has the text as a tooltip in a tight row", () => {
	render(<AudioNote record={makeDownload({ missingAudio })} compact />);
	expect(screen.getByTitle("No Dutch audio, kept English")).toBeInTheDocument();
	expect(screen.getByText("No Dutch audio, kept English")).toHaveClass("sr-only");
});

it("shows nothing when the audio is as chosen", () => {
	const { container } = render(<AudioNote record={makeDownload()} />);
	expect(container).toBeEmptyDOMElement();
});

// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

// A playlist imported from disk is stored as a file:// URL so it can share the
// provider's url field with remote playlists.
const FILE_SCHEME = "file://";

/** The extensions the file picker offers, without the dot. */
export const PLAYLIST_EXTENSIONS = ["m3u", "m3u8", "txt"];

const PLAYLIST_EXTENSION = new RegExp(`\\.(${PLAYLIST_EXTENSIONS.join("|")})$`, "i");

export const isFileUrl = (url: string): boolean => url.startsWith(FILE_SCHEME);

export const fileUrlFromPath = (path: string): string => `${FILE_SCHEME}${path}`;

/** Returns anything that isn't a file:// URL unchanged. */
export const pathFromFileUrl = (url: string): string =>
	isFileUrl(url) ? url.slice(FILE_SCHEME.length) : url;

/** Handles Windows separators too, since the file picker returns native paths. */
export const filenameFromPath = (path: string): string => {
	const parts = path.replace(/\\/g, "/").split("/");
	return parts[parts.length - 1] || path;
};

export const isPlaylistFile = (path: string): boolean => PLAYLIST_EXTENSION.test(path);

export const nameFromFilename = (filename: string): string =>
	filename.replace(PLAYLIST_EXTENSION, "");

/**
 * An address as any screen may show it: a file's name, or the server's name.
 * Providers put the login before the host, in the path or in the query, under
 * any name, so nothing but the server is ever part of it.
 */
export const displayUrl = (url: string): string => {
	if (isFileUrl(url)) return filenameFromPath(pathFromFileUrl(url));
	// Read as a web address, since an address may come without its scheme, and
	// an older WebView finds no server in schemes such as rtsp.
	// Stryker disable next-line Regex: the scheme is optional, so the first match is at the start either way.
	const web = url.trim().replace(/^([a-z][a-z\d+.-]*:\/\/)?/i, "http://");
	try {
		return new URL(web).hostname;
	} catch {
		return "Hidden address";
	}
};

# Architecture

Cinette is a [Tauri 2](https://tauri.app) app. The interface is React and
TypeScript in a system webview. Playlist parsing, storage and downloads are Rust, and
video plays through libmpv, drawn into the same window underneath the webview.

## Repository layout

```
Cinette/
├── apps/
│   └── player/                   the app for desktop, iPhone and iPad
│       ├── src/                  React frontend
│       │   ├── components/       UI by area: channels, player, playlist, settings, downloads, ui
│       │   ├── hooks/            useChannels, useMpv, useDownloads, useUpdateChecker, ...
│       │   └── lib/tauri.ts      every invoke() call to the backend
│       └── src-tauri/            Tauri app: commands, download manager, bundle config
│           └── gen/apple/        Xcode project for iPhone and iPad
├── crates/
│   ├── core/                     mvp-core: platform-independent logic
│   └── tauri-plugin-mpv/         Tauri plugin that embeds libmpv
├── scripts/                      libmpv build and bundling, ffmpeg, release and signing helpers
└── libs/                         libmpv builds (generated, not in git)
```

## Frontend

- `main.tsx` mounts `App.tsx`, which sets up the routes: `/` (channels, movies,
  series and the other tabs), `/player`, `/playlists` and `/settings`.
- `useChannels` provides all provider and channel state through a React context that
  the whole app reads. It loads the providers and channels through TanStack Query.
- TanStack Query caches what the backend answers. Every query, with its key and the
  backend call behind it, is in `lib/queries.ts`. Each key starts with where the data
  comes from, `"local"` for now, so another device can later answer the same queries
  for the remote control. `lib/query-client.ts` sets the cache up: an answer stays
  until the app changes that data and loads it again, a failed call isn't retried, and
  calls go out while the computer is offline, since the backend is on this device.
  Tests make a new client with `createTestQueryClient` or `wrapperFor` from
  `test/query.tsx`.
- `useMpv` polls the player state from Rust every second, and again as soon as the
  video stops or starts moving. It also listens for `mpv://` events such as
  buffering and reconnecting.
- `lib/tauri.ts` is the only file that calls `invoke()`, through `lib/invoke.ts`,
  where a dev build counts the calls. Player commands use the
  `plugin:mpv|<command>` namespace; everything else uses the bare command name.
- Components are in the shadcn style (`components/ui/`), styled with Tailwind CSS 4.
  There is no Tailwind config file. The theme and the custom utilities are in
  `styles/globals.css`. Long channel lists use `@tanstack/react-virtual`.
- A TV gets its own frame and screens from `components/tv/`, and `App.tsx` routes to them
  when `controlsOthers()` is false. See [Android](android.md#the-tv-remote). Logic the TV
  shares with the desktop pages lives in hooks, such as `useSubtitleSearch`,
  `useRemoteControlSettings` and `useCatalog`.

## Backend

### `crates/core` (mvp-core)

Rust with no Tauri or UI dependencies, so mobile apps can reuse it.

| Module | Responsibility |
| --- | --- |
| `iptv/m3u.rs` | M3U and M3U+ parsing, sorting entries into live, movies and series |
| `iptv/xtream.rs` | Xtream Codes API client |
| `iptv/epg.rs` | XMLTV programme guide parsing |
| `iptv/omdb.rs`, `whatson.rs`, `opensubtitles.rs`, `mdblist.rs` | Metadata and subtitle services |
| `ai/gemini.rs` | Optional category sorting with Google Gemini |
| `cache/store.rs` | SQLite storage (bundled `rusqlite`): providers, channels, EPG, watch history, playback positions, downloads and metadata caches |
| `downloads/` | Download model, file paths, ffmpeg invocation, retention, and `recording.rs`, which names recording files and plans when each recording starts, merges, stops or is missed |
| `cast/` | Google Cast's CASTV2 protocol with no I/O: the length-prefixed frames, the CastMessage protobuf, and a session that connects to a receiver, launches the Default Media Receiver and loads, controls and follows the media. The app supplies the TLS connection |
| `models/` | `Channel`, `Playlist` and related types |
| `streams/` | The URLs an item can be fetched from, and what each holds: the probe's parser, the HLS segment and CORS check, for Cast and AirPlay |
| `convert/` | Converting a stream for a receiver that can't play it: ffmpeg's arguments, splitting live Matroska at the clusters that start with a keyframe, cutting MPEG-TS into HLS segments (`ts.rs`) and the playlists for them (`hls.rs`), and the server's HTTP |

### `apps/player/src-tauri`

The app itself. `lib.rs` opens the database in the app data folder and registers the
plugins, and `commands.rs` exposes the core features to the frontend as Tauri commands.
`downloads/` queues downloads and runs the bundled ffmpeg sidecar. `streams/` tells the
frontend which formats an item comes in, probing it with the sidecar when mpv isn't
playing it. `convert/` runs the sidecar to convert a stream for a receiver and serves
it from this computer's address on the local network, only to that receiver and under
a random path. ffmpeg reads a file at its playing speed after a 10-second burst, and
`lan_server.rs` keeps up to 32 MB of the stream in one buffer that every request reads
from. A full buffer holds ffmpeg back, and a receiver that stops reading for 15 seconds
is dropped and counted. For AirPlay from a Mac, `convert/hls.rs` has ffmpeg write
MPEG-TS instead, cuts it into HLS segments in memory and serves them to the Mac's subnet,
with the same window and pacer as the iPhone's converter in `hls_out.rs`. While the
pacer waits, nothing reads ffmpeg's output, which holds it back.

A download keeps one audio track. `components/downloads/StartDownload.tsx` asks which,
with the tracks `get_download_audio` finds or the ones mpv already plays. Just before a
download starts, `downloads/checks.rs` looks at what its file has, and
`mvp-core`'s `downloads/tracks.rs` picks the tracks, by language rather than place, since
a season's episodes can differ.

Recordings of live channels share the downloads table, with the kind `recording`.
Besides `completed` and `failed`, they have three states of their own, `scheduled`,
`recording` and `missed`. Each has its own `channel_id`, and `source_channel_id` names
the live channel. `downloads/recordings.rs` checks when a recording is due to start or
stop, and at least every 30 seconds, and acts on the plan from `mvp-core`. It records
to MPEG-TS with stream copy and stops ffmpeg by writing `q` to its stdin, so the file
is closed cleanly. ffmpeg also gets a length limit a few minutes past the end, so it
stops by itself if the app crashes. Recordings don't use download slots. When one
starts, the running downloads from its provider go back in the queue, and the scheduler
holds them until no recording of that provider runs. When two recordings from one
provider overlap only by their margins, the first stops a few seconds before the second
starts. A recording whose stream fails tries again up to 3 times, after 30 seconds, a
minute and two minutes. Errors keep the provider's address but never the stream's,
which holds the login. At launch, a recording cut off by a quit or crash keeps its file
and is marked finished, and a new recording takes the rest when at least a minute of it
is still ahead. `keep_awake.rs` keeps the computer awake while ffmpeg records, or
converts a stream for a TV, with `caffeinate` on macOS and `systemd-inhibit` on Linux. The commands are
`schedule_recording` and `stop_recording`, and both refuse on iOS and Android.

`quit.rs` asks before closing the app while that would end a recording or a download,
or miss a recording that starts soon. Installing an update asks the same through
`quit_risk`.

`cast/` lists the Google Cast receivers on the local network. The first
`get_cast_receivers` call starts one `_googlecast._tcp` browse through `discovery/`,
which runs until the app quits. Changes go to the frontend as `cast://receivers`, at
most one list every 200 ms, each with a revision so the frontend keeps the newest, and
with whether macOS refuses local network access. A receiver's id is `cast:` and its TXT
`id`, and its address stays in Rust. When several DNS-SD instances claim one id, as
after a restart, the first live one is listed. One that goes away is dropped, unless
`hold_cast_receivers` holds it, as for the active destination and an open picker's
rows. Then it stays listed as unavailable. A receiver that couldn't be reached shows as
unavailable for 30 seconds. At most 128 receivers are listed, and a browse that ends
takes what it found with it. iOS doesn't browse yet, so it lists none.

`remote/` lets one Cinette control another on the same network, on macOS, Linux, iOS
and Android. Android runs the Linux code: `mdns-sd` for DNS-SD, with a Wi-Fi multicast
lock held while the app is in the foreground and remote control runs. iOS runs the
macOS code, with the device key in the Keychain, and starts it only once the user has
opened Devices or Settings, so the local network prompt comes then. `remote_open`
starts it then, and anywhere a start at launch failed. On both, going to the
background withdraws the record and closes the listener, and coming back listens and
advertises again. Open sessions carry on. The controllers hear when Cinette left the
screen and when it's back, so they can say so. An iPhone or iPad plays on meanwhile,
and an Android device refuses to start anything. A TV is only controlled; a phone or tablet
can also control. While a transfer is under way on iOS, `remote/running.rs` asks for a
background task (about 30 seconds), so switching away doesn't stall it; Android keeps
running for a while anyway.
The target listens on TCP port 47130, or any free port when that one is taken, on one
socket that takes IPv4 and IPv6. It only takes connections from this machine and from
the subnets of its own network interfaces, so a computer with a public IPv4 or a global
IPv6 address can't be reached from the internet. It advertises `_cinette._tcp` with
DNS-SD. Every connection is encrypted with Noise XX. Unless the setting is Always
allow, a new controller waits until the user allows it on this screen. The protocol is in
`crates/core/src/remote/`.

### `crates/tauri-plugin-mpv`

| File | Responsibility |
| --- | --- |
| `engine.rs` | `MpvEngine`, the libmpv instance: load, play, pause, seek, volume. No platform code. |
| `renderer.rs` | The `PlatformRenderer` trait (`attach`, `resize`, `detach`) each platform implements |
| `macos.rs`, `linux.rs`, `ios.rs` | The embedded renderers |
| `mpv.rs` | `MpvState`, the managed state that picks the renderer and falls back to a separate window |
| `pip.rs` | Picture in picture. See [below](#picture-in-picture) |
| `sw_render.rs` | mpv's frames drawn on the CPU, for picture in picture on iOS |
| `reconnect.rs` | Detects stalls and dropped connections, reloads the stream, and tells the frontend when the video stops or starts moving |
| `idle_inhibit.rs` | Keeps the display awake during playback |
| `commands.rs` | The `plugin:mpv|*` commands |

## Video rendering

`MpvState::load()` first tries to draw video inside the app window. If that fails, it
emits `mpv://render-fallback` to the frontend and opens a separate mpv window instead.
mpv's own keys control playback there. On Linux mpv also shows its on-screen controls.
The macOS libmpv is built without Lua, which those controls need.

### macOS

`MacosGlRenderer` adds an `NSOpenGLView` with an OpenGL 3.2 Core context below the
webview and gives libmpv an OpenGL render context for it. Decoding uses VideoToolbox.

Every AppKit and OpenGL call has to run on the main thread. The renderer uses the
objc2 bindings and keeps its AppKit objects and render state in dispatch2's
`MainThreadBound`, which only hands them out with a `MainThreadMarker`.
`run_on_main()` runs work on the main thread and waits for it. A small
`on_main_async()` helper queues work without waiting.

Homebrew's libmpv only supports Vulkan, so the build uses libmpv compiled from source
with OpenGL enabled (`scripts/build-libmpv.sh`). Its libraries come from Homebrew on
Apple Silicon and from MacPorts on Intel, since Homebrew no longer builds packages for
Intel Macs.

### Linux

`LinuxGlRenderer` creates a Wayland subsurface below the webview's surface and an EGL
context on it. All EGL and GL calls run on the GLib main thread. X11 sessions use the
separate-window fallback.

On Wayland, mpv decodes with `hwdec=auto-copy-safe`, which copies each decoded frame
back to memory before upload. Zero-copy decoding opens a VA-API display through the
compositor, and libva crashes there on some desktops. X11 keeps zero-copy `auto`.

### iOS

`IosMetalRenderer` passes a `CAMetalLayer` to libmpv as its `wid`, and mpv draws
into it with `vo=gpu-next` on Vulkan through MoltenVK. mpv runs its own draw loop, so
there's no render context to drive. The layer belongs to a view that the Swift side of
the plugin (`ios/Sources/MpvPlugin.swift`) keeps under the transparent webview. libmpv
comes from MPVKit through Swift Package Manager. Building and signing are in
[ios.md](ios.md).

`engine.rs`, `reconnect.rs` and the `plugin:mpv|*` commands are the same as on
desktop, so `lib/tauri.ts`, `useMpv` and the React player controls work unchanged.
`ios.rs` handles what only iOS needs:

- The lock screen's skip buttons, through the engine's relative seek.
- The channel logo on the lock screen. `ios.rs` downloads it with `reqwest` and hands
  the bytes to Swift, because App Transport Security blocks plain HTTP requests made
  through URLSession and most IPTV logos are on HTTP servers. `artwork.rs` decides
  when a logo downloads, shows or is dropped, and keeps the last few. It builds on
  every platform, so its tests run on desktop too.
- `vid=no` while the app is in the background, because iOS ends apps that use Metal
  there, and `vid=auto` when it comes back. Both are engine calls that only `ios.rs`
  makes.
- A small change to `video-aspect-override` after each resize. MPVKit's MoltenVK
  context reads the layer's size only when mpv reconfigures its output, and this
  makes it reconfigure.
- An option list without `ytdl` and `osc`. MPVKit builds mpv without Lua, and
  setting either option fails `mpv_initialize`.

The Swift side does the UIKit work. It creates the Metal view and moves it when React
sends new bounds, the device rotates or Split View changes the window. It sets the
audio session to playback so audio continues on the lock screen, fills in Now
Playing, handles the lock screen controls and keeps the screen awake during playback.
Rust calls the `mvp_ios_*` C functions the Swift package exports, and Swift calls
back through three C callbacks that Rust registers at startup. One reports moving to
and from the background, one passes on lock screen commands, and one tells mpv that
the video view changed size so it redraws at the new size.

#### What iOS leaves out

| Feature | Why | How |
| --- | --- | --- |
| Downloads | iOS apps can't start another program, so the ffmpeg sidecar can't run | The commands return an error, and the tab, buttons and settings are hidden |
| Updater and relaunch | The App Store updates the app | Desktop-only plugins, and `useUpdateChecker` skips mobile |
| Support prompt and links | App Store rules require in-app purchase for tips | Hidden on mobile |
| Separate player window | iOS has one window | If the Metal view fails, the player shows an error |

Rust gates these with `#[cfg(desktop)]` and target-specific dependencies.
Permissions for the desktop-only plugins are in `capabilities/desktop.json`,
which applies only on macOS, Linux and Windows. The downloads code starts the
ffmpeg sidecar from Rust, which capabilities don't govern, so no capability lets
the web view run it. The `shell` plugin stays in the iOS build so the downloads
code compiles unchanged, and nothing calls it there. React checks
`isMobilePlatform()` from `lib/platform.ts`.

#### Layouts

An iPhone always gets the phone layout. An iPad picks one by window width, so Split
View, Stage Manager and rotation switch between them:

| Window width | Layout |
| --- | --- |
| 1024 points or more | Desktop, the same as macOS |
| 744 to 1023 points | Tablet, the desktop layout without drag and drop |
| Under 744 points | Phone, with a tab bar, compact channel rows and a back button in the player |

`layoutModeFor` in `lib/platform.ts` picks the layout, and `usePlatform` checks again
on every resize. A device counts as an iPhone when the short side of its screen is
under 744 points.

### Android

The Android build runs the same frontend and commands, and leaves out what iOS
leaves out. `AndroidSurfaceRenderer` in `android.rs` passes mpv the `Surface` of a
`SurfaceView` as its `wid`, and mpv draws into it with `vo=gpu` and
`gpu-context=android`. The view belongs to the Kotlin side of the plugin
(`android/src/main/java/MpvPlugin.kt`), which keeps it under the transparent webview
and reports each new or destroyed surface to Rust. HTTPS goes through rustls with
Android's certificate checks. [android.md](android.md) covers building, the video
surface and the Gradle project.

### Picture in picture

`MpvState` starts and ends picture in picture, and tells the frontend with `mpv://pip`.
While it's on, a new load plays in the same window, and mpv draws all subtitles, since
the frontend can't draw over it. Each platform shows it its own way:

- macOS: `pip/macos.rs` makes a floating `NSPanel` with its own buttons, and
  `MacosGlRenderer` moves its `NSOpenGLView` there and back. AVKit's picture in picture
  shows video that doesn't come from AVPlayer at the wrong size on macOS.
- iOS: AVKit's own window (`ios/Sources/Pip.swift`). It only takes an app's frames as
  sample buffers, and iOS ends an app that uses the GPU in the background. So
  `sw_render.rs` swaps mpv's Metal output for the software one of its render API, and
  back afterwards. Decoding stays in hardware, with `videotoolbox-copy`. A new output
  restarts the decoder between keyframes, where mpv would give up on hardware decoding
  after three errors, so that limit goes up first.
- Android: the system's, which shrinks the whole activity and pauses the page.
  `PictureInPicture.kt` hides the page and has the video fill the window.
- Linux has none. Wayland has no way for an app to keep its window on top.

## Data flow

```
React component
  → src/lib/tauri.ts (invoke)
    → Tauri command (src-tauri/src/commands.rs or the mpv plugin)
      → mvp-core or MpvState
```

Going the other way, Rust sends Tauri events: `download://progress` and
`download://removed` for downloads and recordings, and `mpv://first-frame`,
`mpv://buffering` and `mpv://render-fallback` from the player.

## Storage

Everything lives in the app data folder (`app.cinette` under
`~/Library/Application Support` on macOS, `~/.local/share` on Linux):

- `maxvideoplayer.db`: the SQLite database
- `settings.json`: the OMDb, MDBList and OpenSubtitles keys, the download folder and
  the number of downloads that run at once, via the Tauri store plugin
- `gemini.json`: the Gemini key
- `downloads/`: downloaded movies and series, with recordings in `downloads/recordings/`

The webview's local storage keeps some per-provider preferences, such as refresh
intervals, and the player preferences in `lib/player-prefs.ts`: `mvp_default_volume`
and `mvp_hwdec`. The recording margins are `mvp_recording_start_early` and
`mvp_recording_end_late`, in minutes, in `lib/recordings.ts`. The volume picked in the
player lasts until the app quits, in session storage (`mvp_volume`).

## Updates

`tauri-plugin-updater` reads
`https://github.com/MaxMB15/Cinette/releases/latest/download/latest.json` at
launch and every two hours, and `useUpdateChecker` shows a banner when there's a new
version. Updates are verified against the public key in `tauri.conf.json`. Linux
`.deb` and `.rpm` installs download the new package and install it with `pkexec`,
because the Tauri updater only handles AppImages there.

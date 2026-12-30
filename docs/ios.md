# iOS and iPadOS

The iPhone and iPad app is the desktop app built with Tauri's mobile tooling. It
lives in `apps/player` and shares the React frontend and the Rust crates. Video plays
through libmpv from [MPVKit](https://github.com/mpvkit/MPVKit) release
`1.1.0-n9.0.2`, so live `.ts` channels, HLS and `.mkv` files all play the same way
they do on desktop. The app needs iOS or iPadOS 17.5 and ships through TestFlight and
then the App Store.

How the iOS pieces fit together is in [architecture.md](architecture.md#ios).

## How it differs from desktop

- mpv draws with `vo=gpu-next` on Vulkan through MoltenVK, into a `CAMetalLayer`
  under the transparent webview. The renderer is `crates/tauri-plugin-mpv/src/ios.rs`,
  and the UIKit side is `crates/tauri-plugin-mpv/ios/Sources/MpvPlugin.swift`.
- The updater, relaunch and downloads are off. The App Store updates the app, and
  iOS can't run the ffmpeg binary that downloads use.
- The donation prompt and support links are hidden, because App Store rules don't
  allow them.
- An iPhone always gets the phone layout. An iPad picks the phone, tablet or desktop
  layout by window width, so Split View and rotation switch between them.
- Audio keeps playing on the lock screen, which shows the channel name and logo.
- Picture in picture uses AVKit, with frames mpv draws on the CPU. See
  [Picture in picture](architecture.md#picture-in-picture). An iPhone Simulator has none,
  so test it on an iPad Simulator or a real device.
- Remote control runs the macOS code: Bonjour through `dns_sd.h`, which iOS allows
  for the service types in `NSBonjourServices` (`_cinette._tcp`; Cast's
  `_googlecast._tcp` joins it when the iOS app looks for receivers), and the same TCP
  listener. The device key is in the Keychain, on this device only,
  so a restored backup doesn't copy the device id. Other devices only find the app
  while it's in the foreground: going to the background withdraws the record and
  closes the listener, and coming back opens both again. Sessions already open carry
  on while iOS keeps the app running, as it does while audio plays.
- Remote control starts the first time the user opens Devices or Settings, not at
  launch, because starting it is what makes iOS ask about the local network. After
  that it starts with the app (`remoteOpened` in `settings.json`).
- The iOS app on an Apple Silicon Mac most likely reads its model as `arm64` and calls
  itself an iPhone to other devices. Whether the app is offered on Mac at all is set in
  App Store Connect.

## Building

You need:

- Xcode 26. App Store uploads need the iOS 26 SDK.
- The Rust targets: `rustup target add aarch64-apple-ios aarch64-apple-ios-sim`
- Node.js and pnpm, as in [development.md](development.md#prerequisites), and
  `pnpm install` at the repository root

You don't need `scripts/build-libmpv.sh` or the ffmpeg sidecar. Swift Package Manager
downloads MPVKit on the first build.

To build for the simulator and start the app:

```bash
cd apps/player
pnpm tauri ios build --debug --target aarch64-sim

xcrun simctl boot "iPhone 17 Pro"    # skip if a simulator is already running
open -a Simulator
xcrun simctl install booted src-tauri/gen/apple/build/arm64-sim/Cinette.app
xcrun simctl launch booted app.cinette
```

Before building for the simulator again, move or delete
`src-tauri/gen/apple/build/arm64-sim`. The CLI fails when the app from the last build
is still there.

Always build through `pnpm tauri ios build`. The Xcode project's "Build Rust Code"
step asks the Tauri CLI that started the build for its options, so a plain
`xcodebuild` run stops there with `ConnectionRefused`.

### On your own iPhone or iPad

On the device, turn on Developer Mode in Settings → Privacy & Security, and connect
it to the Mac with a cable. Then build, install and start the app:

```bash
cd apps/player
pnpm tauri ios build --debug --target aarch64 --export-method debugging

xcrun devicectl list devices    # note the device's identifier
xcrun devicectl device install app --device <identifier> \
  src-tauri/gen/apple/build/arm64/Cinette.ipa
xcrun devicectl device process launch --device <identifier> app.cinette
```

The build bundles the frontend, so the app runs without the Mac once it's installed.
As with the simulator, move or delete `src-tauri/gen/apple/build/arm64` and
`src-tauri/gen/apple/build/max-video-player_iOS.xcarchive` before the next build.

Builds from before 0.8.0 used the bundle ID `com.maxvideoplayer.app`, so a device
that has one keeps it as a separate app, with its own data. Delete it from the device
once the new build is on it.

The project signs automatically with team `3MLC4VWP96`, the maintainer's. A debug
build uses the team's wildcard development profile, so it doesn't register
`app.cinette` on the developer portal. TestFlight still needs the step
under [Register the app](#1-register-the-app).

If you're not on that team, open the project with `pnpm tauri ios open`, select the
`max-video-player_iOS` target, open Signing & Capabilities, and pick your own team.
Change the bundle identifier too, because `app.cinette` belongs to the
maintainer's team. Don't commit either change.

The first time the app loads a playlist or stream from a local address such as
`192.168.1.20`, iOS asks to let it find devices on the local network. If you decline,
turn it back on in Settings → Privacy & Security → Local Network. A VPN such as
Tailscale, on the phone or the Mac, can keep the phone from reaching the Mac's local
address at all. Turn it off while testing against a server on the Mac.

#### With the dev server

To have the frontend reload as you edit it, run the dev server instead:

1. Start it and open the project in Xcode:

   ```bash
   cd apps/player
   pnpm tauri ios dev --open --host
   ```

   Pick the Mac's Wi-Fi address if it asks. Keep the command running, because the
   app loads its pages from it and Xcode's "Build Rust Code" step talks to it.
2. In Xcode, choose the device as the run destination and click Run.

The phone and the Mac have to be on the same network for this one.

## The Xcode project

`apps/player/src-tauri/gen/apple` is checked in. XcodeGen generates
`max-video-player.xcodeproj` from `project.yml`, which sets the MPVKit version, the
Info.plist keys and the linked frameworks. Keep MPVKit on its LGPL product. The App
Store build can't contain anyone else's GPL code.

After you edit `project.yml`:

```bash
cd apps/player/src-tauri/gen/apple
rm -rf Externals    # the next build recreates it
xcodegen generate --spec project.yml
git diff
```

XcodeGen adds any `libapp.a` it finds under `Externals/` to the project, which is why
that folder goes first. It also rewrites `max-video-player_iOS/Info.plist` and drops
the quotes around `DEVELOPMENT_TEAM`, so undo those parts of the diff unless you meant
to change them.

A build writes the app version from `tauri.conf.json` into `Info.plist`. The release
bump sets the same version in `project.yml` and `Info.plist`, so neither a build nor
XcodeGen changes it. A build with `--build-number` or a `bundle.iOS.bundleVersion`
override writes that number into `Info.plist`. Don't commit it.

A build also sets each key of `src-tauri/Info.plist`, which the macOS app uses, and
then each key of `src-tauri/Info.ios.plist` on `Info.plist`, a whole value at a time.
So when iOS needs its own value for a key the macOS file sets, such as App Transport
Security or the local network text, `Info.ios.plist` sets it too, with the value in
`project.yml`. `ios_project_tests.rs` checks that a build leaves the checked-in
`Info.plist` as it is.

### App icon

Every app icon, for the desktop, iOS and Android, is made from
`src-tauri/icons/icon.svg`. To change the icon, edit that file and run these from
`apps/player/`:

```bash
pnpm tauri icon src-tauri/icons/icon.svg
python3 -I ../../scripts/ios-icons.py
```

The SVG has to fill the whole square, with no transparent pixels and no rounded
corners of its own. iOS and macOS 26 round the corners themselves. On macOS 26 an
icon that has its own rounded corners and a transparent margin comes out paler and
embossed. macOS 15 shows the square as it is. Android 8 and later show only the
middle two thirds of the icon and crop that to the launcher's shape. A round
launcher cuts off the corners of the frame and the tip of the play button. Only a
circle 61% as wide as the icon is sure to show.

`pnpm tauri icon` writes the desktop and Android icons to `src-tauri/icons` and the
iOS icons to `src-tauri/gen/apple/Assets.xcassets/AppIcon.appiconset`. The iOS
icons have an alpha channel, and App Store Connect rejects a 1024 px icon that has
one. `scripts/ios-icons.py` removes the alpha channel and copies the icons to
`src-tauri/icons/ios`. It also deletes any icon there that the Xcode set doesn't
have, so both folders hold the same icons.

The script changes nothing if an icon isn't an 8-bit RGB or RGBA PNG or has a
pixel that isn't fully opaque. An SVG with transparent parts fails that check.
`tauri icon` fills those parts of the iOS icons with its `--ios-color`, white by
default, but leaves the pixels at their edges slightly see-through.

`icon.icns` comes out with different bytes on every run, even when the images in it
are the same. If you ran `pnpm tauri icon` without changing the SVG, restore it with
git.

### Privacy manifest

`max-video-player_iOS/PrivacyInfo.xcprivacy` says the app doesn't track anyone, and
collects one thing: that it was used, which Apple calls product interaction, for
analytics, and not linked to who used it. That's the count the app asks about, in
[privacy.md](privacy.md#counting-how-many-people-use-cinette). The file also gives
Apple's reasons for the APIs that need one. The calls come
from code linked into the app binary, such as the Rust standard library, SQLite and
mpv:

| Category | Reason | Why |
| --- | --- | --- |
| File timestamp | `C617.1` | `stat` and similar calls on files inside the app container |
| Disk space | `E174.1` | `statfs` to check for free space before writing files |
| System boot time | `35F9.1` | `mach_absolute_time` to measure elapsed time |
| User defaults | `CA92.1` | Settings the app reads and writes for itself |

If App Store Connect emails an `ITMS-91053` warning about a missing reason after an
upload, add the category it names.

### App Transport Security

App Transport Security covers URLSession, AVPlayer and the web view. mpv and `reqwest`
open their own connections, so streams and API calls over plain HTTP aren't affected.
`apps/player/src-tauri/Info.ios.plist` turns on `NSAllowsArbitraryLoadsForMedia`,
since AirPlay hands AVPlayer the provider's stream, which is usually plain HTTP. It
also turns on `NSAllowsArbitraryLoadsInWebContent`, so channel logos served over HTTP
still load, and `NSAllowsLocalNetworking`, which
lets the web view reach local addresses. It sets `NSAllowsArbitraryLoads` to `false`
on purpose. The Tauri CLI merges this file over the macOS `Info.plist`, which allows
all loads, so leaving the key out would turn App Transport Security off on iOS too,
and App Review asks for a reason when an app does that. HTTP logos load in the
simulator but haven't been checked on a device yet.

### The device's name

Remote control advertises a device by its name until the user gives it another one in
Settings. On macOS, Linux and Android that's the name the system's settings give the
device. Since iOS 16, `UIDevice.current.name` returns only the model, such as
"iPhone", unless the app has the
`com.apple.developer.device-information.user-assigned-device-name` entitlement, which
Apple grants on request. Until it does, an iPhone or iPad keeps "iPhone" or "iPad",
from its type. Once Apple has granted it:

1. Add the entitlement to the app ID in the developer account, and regenerate the
   provisioning profiles CI signs with.
2. Add it to `project.yml`, under the target's `entitlements` as a `properties` key set
   to `true`, and to `max-video-player_iOS/max-video-player_iOS.entitlements`, which
   `project.yml` writes. Don't add it before Apple grants it: a build signed without it
   fails.
3. Read `UIDevice.current.name` on the main thread in `system_name()` in
   `apps/player/src-tauri/src/remote/device.rs`. `default_name()` cleans it and falls
   back to the type, as on the other platforms.

The name goes out on the local network, so the privacy policy should say it does.

## Logs

On iOS the Rust logs go to the system log under the subsystem
`app.cinette`, category `rust`. Debug builds also send Tauri's own
messages there, under the category `app`. The Swift plugin uses `NSLog`, which has
no subsystem, so its messages only carry the app's process name. To watch them all
live, open Console on the Mac, select the device and click Start. Then type
`Cinette` in the search field and pick Process from the menu that appears.
Searching for `subsystem:app.cinette category:rust` shows only the Rust
lines. Console hides Rust's DEBUG lines until you turn on Include Info Messages in
the Action menu, and TRACE lines until you turn on Include Debug Messages. Xcode's
debug console shows everything when Xcode started the app.

Before a line reaches either log, the Rust side takes out logins, passwords, API keys
and tokens, and shortens every address. An address keeps its server, and keeps the
end of its path only when that's a stream ID or a well-known name such as
`index.m3u8` or `get.php`. So a stream address looks like
`http://host:8080/…/12345.ts`. Any other file name is cut down to its extension, as
in `https://cdn.example.com/….m3u8`, and queries become `?…`. A Rust panic goes
through the same steps and reaches both logs too. The Swift plugin only logs audio
session errors, which carry no addresses.

The app also writes the Rust logs to `Library/Caches/Logs/app.log` in its container.
When the file reaches 5 MB it becomes `app.log.1` and a new `app.log` starts, so the
newest lines are always kept. At launch the last run's `app.log` becomes
`app.previous.log`. To copy a file to the Mac:

```bash
xcrun devicectl device copy from --device <identifier> \
  --domain-type appDataContainer --domain-identifier app.cinette \
  --source Library/Caches/Logs/app.log --destination app.log
```

This only works for a build signed for development, such as one that Xcode or
`tauri ios dev` installed. iOS doesn't let `devicectl` into the container of a
TestFlight or App Store build, so use Console for those.

## Continuous integration

| Workflow | Runs on | What it does |
| --- | --- | --- |
| [iOS](../.github/workflows/ios.yml) | Pushes and pull requests to `main` and `dev` that touch the app | A debug build for the simulator. Nothing is signed. |
| [iOS TestFlight](../.github/workflows/ios-testflight.yml) | Manual | A release build for devices, signed for the App Store and uploaded to TestFlight |

The TestFlight workflow uses the `macos-signing` environment, so a reviewer approves
each run, and it only runs from `dev`, `main` or a `v*` tag. Its first job checks the
ref again before the signing job starts, and checks who started the run. The users
listed in the `RELEASE_ALLOWED_ACTORS` variable can, or the repository owner when it
isn't set, as for the release workflows. Setting the variable replaces the owner, so
list the owner in it too. Re-running all jobs runs that check again for whoever
starts the rerun. Re-running only the signing job skips it, so the signing job then
refuses anyone but the person who started the run.

The version comes from `tauri.conf.json` as usual. The build number is the
workflow's run number, which goes up with every run as TestFlight requires. It
doesn't use `--build-number`, because that appends a fourth number to the version
and App Store Connect rejects it.

To run it, open Actions → **iOS TestFlight** → **Run workflow**, pick `dev` or
`main`, and approve the deployment when it asks. The same works from a terminal:

```bash
gh workflow run ios-testflight.yml --ref dev
```

GitHub only accepts manual runs of a workflow that's on the default branch, so
neither works until this file reaches `main`. The build shows up in App Store
Connect under TestFlight a few minutes after the upload, once Apple has processed it.

## TestFlight setup

This is done once. You need the Apple Developer Program membership that signs the
macOS app, and the Account Holder or Admin role.

### 1. Register the app

1. On [developer.apple.com → Identifiers](https://developer.apple.com/account/resources/identifiers/list),
   click **+**, choose **App IDs** and then **App**, and register the explicit bundle
   ID `app.cinette`. The app doesn't need any capabilities.
2. In [App Store Connect → Apps](https://appstoreconnect.apple.com/apps), click **+** →
   **New App**. Choose iOS, pick the bundle ID, and enter a name and an SKU. The name
   has to be unique on the App Store.

### 2. Choose how CI signs

The workflow signs one of two ways. It picks the first one when its three secrets
are set.

**With a certificate and profile.** You manage the files, and they last a year.

1. Xcode → Settings → Accounts → select your team → Manage Certificates → **+** →
   **Apple Distribution**.
2. In Keychain Access, find "Apple Distribution: …" under My Certificates, export it
   with its private key as a `.p12`, and set a password.
3. On [developer.apple.com → Profiles](https://developer.apple.com/account/resources/profiles/list),
   click **+**, choose **App Store Connect** under Distribution, pick
   `app.cinette` and the certificate, and download the profile.
4. Add three secrets to the `macos-signing` environment:

   | Secret | Value |
   | --- | --- |
   | `IOS_CERTIFICATE` | `base64 -i distribution.p12 \| pbcopy` |
   | `IOS_CERTIFICATE_PASSWORD` | The `.p12` password |
   | `IOS_MOBILE_PROVISION` | `base64 -i profile.mobileprovision \| pbcopy` |

**Through the API key.** Without those secrets, Xcode creates and uses cloud-managed
certificates itself. This needs the App Store Connect API key to be a team key with
the Admin role. This way hasn't been tried yet.

### 3. Check the API key

The upload uses the same API key as macOS notarization: `APPLE_API_KEY_ID`,
`APPLE_API_ISSUER` and `APPLE_API_PRIVATE_KEY` in the `macos-signing` environment.
See [macos-signing.md](macos-signing.md). Its role has to allow uploading builds,
and signing through the key needs Admin.

### 4. Answer App Store Connect's questions

- **Export compliance.** `Info.plist` sets `ITSAppUsesNonExemptEncryption` to
  `false`, because the app only uses encryption for HTTPS and other TLS connections.
  App Store Connect then doesn't ask about it for each build.
- **App Privacy.** This is required before submitting to the App Store, and has to
  match the privacy manifest. Up to 0.8.0 the answer was Data Not Collected. From
  1.0.0 on, choose **Usage Data → Product Interaction**, for **Analytics**, **not
  linked** to the user and **not** used for tracking. It's only that the app was
  used, once a day at most, and only after a yes. Apple lets an app leave out data
  that's optional for the user only under conditions this doesn't meet, so it has to
  be listed. Requests for metadata, subtitles and category sorting go
  straight from the device to those services, with the user's own keys where one is
  needed.

## Licensing

The App Store's terms add restrictions that GPLv3 forbids, so a third party can't
put GPL code on the store. The copyright owner can, because the owner isn't bound
by their own license, and the [contributor agreement](../CLA.md) gives the owner
the rights to ship contributions too.

That only holds while nobody else's GPL code is in the iOS build:

- Use the `MPVKit` product, never `MPVKit-GPL`.
- Add no other GPL dependencies.

The LGPL requires that users can relink the app with a changed library. The full
source is public, so anyone can rebuild it.

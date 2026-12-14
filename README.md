<div align="center">

<img src="assets/icon.png" width="96" height="96" alt="Soundstage icon">

# Soundstage

**An independent, Discord-style desktop client for TeamSpeak 6 servers — with simultaneous multi-stream viewing, a freeform drag-and-resize canvas, and native or browser pop-outs.**

Windows and Linux x64 · Open-source community alpha · MIT license

[Download](#download) · [Features](#what-makes-soundstage-stand-out) · [Screenshots](#screenshots) · [Keyboard Shortcuts](#keyboard-shortcuts) · [Build from Source](#build-from-source) · [Privacy & Security](#privacy--security)

</div>

![Soundstage in a voice call: Freeform Canvas with a large game stream, code-editor and music-studio streams side by side, a picture-in-picture visualizer with Stream info, the channel tree with speaking rings and channel chat](docs/screenshots/hero-canvas.png)

> [!NOTE]
> Soundstage is an independent, open-source community project. It is not affiliated with or endorsed by TeamSpeak Systems or Discord. It is alpha software: read [Alpha status](#alpha-status) before you rely on it.

Connect directly to any TeamSpeak 6 server you choose. You don't need a hosted gateway, an administrator account or the official desktop client.

## Download

**[Get the latest release](https://github.com/bderkhan/soundstage-ts6/releases/latest)**

| Platform | File | What it is |
| --- | --- | --- |
| Windows x64 | `Soundstage-0.1.2-alpha.3-Setup-x64.exe` | Per-user installer with Start menu and desktop shortcuts |
| Windows x64 | `Soundstage-0.1.2-alpha.3-Portable-x64.exe` | No installer; unpacks to a temporary folder each time it starts |
| Debian / Ubuntu x64 | `soundstage-ts6_0.1.2~alpha.3_amd64.deb` | System package with the setuid Chromium sandbox helper |
| Linux x64 | `Soundstage-0.1.2-alpha.3.AppImage` | Single file; needs FUSE 2 and a working Chromium sandbox |
| All | `SHA256SUMS.txt` | SHA-256 checksums for the files above |

Check your download before you run it: `sha256sum -c SHA256SUMS.txt --ignore-missing` on Linux, or `Get-FileHash <file> -Algorithm SHA256` in PowerShell, and compare the result with `SHA256SUMS.txt`.

**Windows**

- The builds are not code-signed yet, so Microsoft Defender SmartScreen may warn that it doesn't recognize the app. Run it only if the checksum matches.
- Setup installs Soundstage for your account in `%LOCALAPPDATA%\Programs\Soundstage`. Setup and the uninstaller change nothing while Soundstage is running: close it, then choose **Retry**. If an upgrade fails partway, Setup restores the previous version. Neither touches your profile (see [Local data](#local-data)), and the uninstaller only removes shortcuts that still point to Soundstage.

**Linux**

- Install the `.deb` with your package manager. It installs Soundstage in `/usr/lib/soundstage-ts6` with the Chromium sandbox helper, a `soundstage-ts6` command and a desktop entry.
- The AppImage needs FUSE 2 for mounting and a working Chromium sandbox. If your distribution restricts user namespaces, use the Debian package instead.
- Soundstage never turns the Chromium sandbox off: without one it refuses to start. Don't run it as root or with `--no-sandbox`.

### Connect to a server

1. Enter the server's hostname or IP address. Include the voice port if it isn't the default, for example `voice.example.org:12000` or `[2001:db8::1]:12000`. Ask the server operator if you need access.
2. Choose a nickname, enter the server password if there is one, and select **Connect**. You join ready to talk on voice activity; turn on **Join servers muted** in **Voice settings** to start muted instead. If the microphone is unavailable or access is refused, you stay connected and muted.
3. Select a channel to join, a member to message them, or **Voice Connected** to open the call. Press **Ctrl+K** to find a channel.
4. Choose devices, voice activity or push-to-talk in **Voice settings**, which you can open before you connect.

## What makes Soundstage stand out

### Freeform Canvas and multi-stream stage

Watch and share several streams at once, side by side.

- **Grid** shows every stream at the same size; drag a tile to reorder it.
- **Spotlight** puts one stream up front with the others in a filmstrip.
- **Canvas** lets you place streams anywhere. Drag a tile by its picture or title, resize it from all four corners and all four edges with 8 px magnetic snapping and alignment guides (hold **Shift** to place freely), overlap tiles as picture-in-picture, and raise any tile with a click.
- **Fit / Fill** per tile: show the whole picture, or fill the tile edge to edge.
- **Stream info** per tile shows the received resolution and measured frame rate. It's off by default.
- **Watch** one stream, then **+ Watch too** for more. Extra streams start muted, and each has its own volume when the sender shares audio.

### Pop-outs anywhere

- Pop out one stream, the whole stage, or a subset you choose with **Choose streams to pop out** (three or more streams).
- **Desktop window:** a native window with its own Grid, Spotlight and Canvas layouts, Fit / Fill, **Keep on top**, **Full screen** and **Reattach**.
- **Browser view:** a one-time view in Chrome or Edge on the same computer, decoded with WebCodecs. Soundstage relays only the streams you chose over loopback, and the link works once and expires after 30 seconds.
- Audio always stays in the main window.

### Discord-grade desktop experience

- Server rail with opt-in saved servers, a collapsible channel tree, a **Ctrl+K** quick switcher and compact drawers for small windows. Saved servers can have an optional **alias** (shown in the saved list and the rail instead of the address) and a **default channel** that you join automatically after connecting, if it exists and has no password. **Edit** changes a saved server without connecting.
- **Ctrl+F** searches the open conversation (channel or private chat): matches are highlighted, **Enter** and **Shift+Enter** step through them, **Esc** closes the search first.
- Select your name in the bottom-left corner for your profile card: set **Online** or **Away** with a message, **change your nickname** while connected, **copy your TS6 unique ID**, or open **Identity & Security**.
- Rich chat: `**bold**`, `*italic*`, `~~strikethrough~~`, quotes, inline code and fenced code blocks with a **Copy** button. Copying a message keeps its formatting marks.
- An offline emoji picker (**Ctrl+E**) with search and recents. It loads nothing from the internet.
- Server chat, private messages with typing indicators, @-mention highlights and synthesized notification sounds with their own volume (0–100 %, default 70 %). **Quiet mode** (do not disturb) holds back notification sounds and overlay chat toasts; short, soft tones confirm **mute**, **unmute**, **deafen** and **undeafen** (**Mute & deafen sounds**, on by default).
- Clickable web links are opt-in, and Soundstage asks before opening your browser. No link previews.
- **Voice settings** and **Identity** are available on the connection screen, before you join anything.
- **Appearance** (**Settings → Appearance**): **Dark**, **Onyx** (true black for OLED) and **Ash** themes applied before the first paint, **Compact / Default / Spacious** density, **90–120 %** chat font scale, **12-hour / 24-hour** timestamps (updates messages on screen immediately), and a **draggable channel list width** (196–340 px, double-click to reset).
- An optional, off-by-default [desktop overlay](#desktop-overlay) that shows who is talking on top of games and apps, without hooking into them.
- Optional, off-by-default [tray icon, minimize to tray, global Mute / Deafen / Away hotkeys and start on login](#tray-global-hotkeys-and-startup).

### Native TeamSpeak 6 protocol, no gateway

- Direct UDP voice and text through [teamspeak-js](https://github.com/HoneyBBQ/teamspeak-js), with Opus voice encoded and decoded through WebCodecs.
- Voice activity detection or push-to-talk with a key you choose (while Soundstage is focused). A **push-to-talk release delay** (0–1000 ms, default 200 ms) keeps sending briefly after you let go so the end of a word isn't cut off; muting, deafening or disconnecting ends it at once.
- **Microphone input gain** (0–200 %, default 100 %) in Voice settings, applied before noise suppression; the microphone test meter follows it.
- Noise suppression you choose in **Voice settings**: **Off** or **Standard** (Chromium's WebRTC suppression) add no delay; **AI Fast** and **AI Clean** run the bundled [FastEnhancer](https://github.com/ryyr-ry/fastenhancer-web) Tiny or Base model on your device and add 18.7 ms. Standard is the default. If the AI engine can't start, Soundstage switches to Standard and says so; your microphone keeps working.
- **Echo cancellation** and **Automatic gain control** switches, and **Test microphone** with a level meter and optional *Hear yourself* playback. The test opens the microphone only when you select it, never sends anything, and stops when Voice settings close.
- Push-to-whisper: hold a separate key to talk only to the members and channels you pick, in any channel.
- **Local voice recording:** opt-in **Record** button in the voice dock and call bar saves a single mixed Opus/WebM (`48 kHz`, `96 kbps`, `0600`) to the file you pick after setting the native TeamSpeak `client_is_recording` flag so everyone on the server sees you are recording; chunks flush every 1.5 s for crash safety, and recording stops cleanly on channel switch, disconnect or close.
- Channel files: browse, upload, download, or drop a file onto the chat. Soundstage asks before every upload.
- Channel and member actions from the right-click menu: create, edit, move or delete channels, read descriptions, and poke, move, kick or ban members. The server decides what you're allowed to do.
- **User menu** on anyone in the channel tree, the member list or a call tile (right-click or **Shift+F10**): their own **volume from 0 to 200%** (applies while you drag, double-click for 100%, kept per person across reconnects), **Mute for me** (also asks the server to stop sending you their voice), **Send Message**, **Watch Stream** when they're live in your channel, **Add to / Remove from Whisper List**, **User Info** (client version and platform, connected and idle time, away message, server and channel groups, TS6 UID), **Manage Groups** for admins, **Copy Nickname**, **Copy TS6 UID**, and the moderation actions.
- **Server tools:** ban list and unban, bans by unique ID, server and channel groups, privilege keys (create for a server group or a channel group in a channel, copy, delete), invite passwords (temporary server passwords for 1 hour, 24 hours or 7 days, with copy and delete), server info (version, platform, uptime, slots) with the server name and welcome message, and privilege key redemption.
- **TeamSpeak avatars** on the channel tree, member list, chat and call tiles, downloaded only when someone has one. Set, replace or remove your own in **Settings → Account & App**.
- **Offline messages:** the envelope beside the server name opens your TeamSpeak inbox on that server: read (marks it read), delete, and leave a message for someone on the server or by unique ID, even while they're offline.
- On-demand **Connection info** with ping, packet loss and traffic. It polls only while open.
- Away status with a message, a live nickname change (the server decides whether a name is free or allowed), and **per-member voice volume** from 0 to 200 % with **Mute locally**, in the member list (double-click the slider for 100 %) and in a member's right-click menu. It is saved for that person's TeamSpeak unique ID on this device, so it comes back when they rejoin or you reconnect, whatever client ID the server gives them.

### Private by default

A blank first run, no network connections until you select **Connect**, an encrypted local identity, an always-on Chromium sandbox and no saved passwords. See [Privacy & Security](#privacy--security).

## Screenshots

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/multistream-grid.png" alt="Four live streams in an equal 2x2 grid with Stream info on every tile and the member list showing speaking rings and an away badge">
      <p><b>Multi-stream grid.</b> Four live streams with per-tile Stream info, controls and a member list with speaking and away indicators.</p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/popout-viewer.png" alt="Desktop pop-out window in Canvas layout: a full-size game stream with three overlapping picture-in-picture streams and Keep on top, Full screen and Reattach buttons">
      <p><b>Desktop pop-out.</b> A detached window with its own Canvas, plus Keep on top, Full screen and Reattach.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/chat-and-tools.png" alt="Channel chat with bold, italic, strikethrough, quote, mention and a fenced code block with a Copy button, with the emoji picker open">
      <p><b>Chat and tools.</b> Markdown, a code block with Copy, mentions and the offline emoji picker.</p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/stream-presets.png" alt="Share dialog listing windows with thumbnails and the Resolution, Frame rate and Priority presets">
      <p><b>Share presets.</b> Pick a window, screen or camera, then set resolution up to 4K, frame rate, bitrate and whether to favor motion or sharp text.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/first-run.png" alt="Blank first-run connection screen with empty fields, an unchecked Remember option and Identity and Voice settings buttons">
      <p><b>First run.</b> Empty fields, nothing remembered, and Identity and Voice settings before you connect.</p>
    </td>
    <td width="50%" valign="top">
      <p>All screenshots come from the real app on Linux, connected to a disposable local test server. Names, channels, saved servers and messages are fictional, and the streams are generated test videos.</p>
    </td>
  </tr>
</table>

## Keyboard shortcuts

Shortcuts work while a Soundstage window is focused, except the overlay lock key, which is system-wide while the overlay is shown, and the optional global Mute / Deafen / Away hotkeys you set in Settings. System-wide push-to-talk isn't available yet. Press **Ctrl+/** or **?** in the app for the full list.

| Where | Keys | Action |
| --- | --- | --- |
| Anywhere | **Ctrl+K** | Quick channel switcher |
| Anywhere | **Ctrl+/** or **?** | Show keyboard shortcuts |
| Anywhere | **Esc** | Close the nearest menu, panel or dialog. Never disconnects |
| Voice | **Right Ctrl** (hold, rebindable) | Push to talk, when Transmit is set to push-to-talk |
| Voice | **Right Alt** (hold, rebindable) | Push to whisper to your whisper list |
| Chat | **Enter** · **Shift+Enter** | Send · new line |
| Chat | **Ctrl+E** | Open or close the emoji picker |
| Chat (conversation visible) | **Ctrl+F** · **Enter** · **Shift+Enter** · **Esc** | Search this conversation · next match · previous match · close the search |
| Members, channels and call tiles | **Shift+F10** | Open the actions menu (same as right-click) |
| Channel tree (while dragging a member) | **Esc** | Cancel the move |
| User menu | **↑** · **↓** · **Home** · **End** | Move between items (Home reaches the volume slider) |
| User menu volume | **←** · **→** · **Page Up** · **Page Down** | Lower or raise their volume |
| Canvas (tile focused) | **Arrow keys** | Move the tile 10 px |
| Canvas (tile focused) | **Shift+Arrow keys** | Resize the tile 10 px |
| Canvas (tile focused) | **Page Up** · **Page Down** | Bring to front · send to back |
| Canvas (while dragging) | **Shift** · **Esc** | Place without snapping · cancel the move or resize |
| Desktop pop-out | **F11** · **Esc** | Enter · leave full screen |
| Desktop pop-out | **Ctrl+Shift+T** | Keep on top (Windows and X11; on Wayland use your desktop's window menu) |
| Desktop pop-out | **Ctrl+W** | Reattach to the main window |
| Desktop pop-out | **Shift+F10** or **Menu** | Open the pop-out window menu |
| Browser view | **1–9** · **0** or **Esc** | Spotlight that stream · back to the grid |
| Browser view | **F** · **I** | Full screen · show resolution and frame rate |
| System-wide, overlay on and connected | **Ctrl+Shift+O** (rebindable) | Unlock the overlay to drag it · lock it again |
| System-wide, global hotkeys on and connected | none by default (you record them) | Toggle mute · toggle deafen · toggle Away |

## Desktop overlay

Turn it on in **Voice settings → Overlay**. It is off by default; until you enable it and connect, no overlay window, process or shortcut exists.

- **Speaking only** (default) shows members as they talk and nothing when the channel is quiet. **All voice members** shows your channel (up to 8, then "+N more").
- Pills show initials, name, a green ring while speaking, and mute, deafen and LIVE badges. Optional 4-second toasts for new channel messages and DMs, with **Hide message text** to show only the sender.
- Pick a corner or select **Unlock & drag position** (or press **Ctrl+Shift+O**), drag the overlay anywhere and drop it; it locks again and remembers the spot and its display, kept inside the screen when displays change. Opacity 40–100 %, Compact size and the display are in the same section.
- It is an ordinary transparent window that clicks pass through. Nothing is injected into games, so there is no graphics hook for anti-cheat to flag. It works over **borderless / windowed full screen** games and desktop apps. Classic exclusive full-screen games own the display and may hide it. The page is event-driven (no animation loop or polling) and the window unmaps itself when it has nothing to show.
- Windows and Linux X11. Wayland compositors decide stacking and global shortcuts themselves, so the overlay may not stay on top or the shortcut may not work there.

## Tray, global hotkeys and startup

All in **Settings → Account & App → Desktop & Hotkeys**, and all off by default: until you turn something on, Soundstage creates no tray icon, registers no system-wide shortcut, never changes your login items, and closing the window quits.

- **Show system tray icon.** The menu has **Open / Hide Soundstage**; while connected also **Mute / Unmute microphone**, **Deafen / Undeafen**, **Toggle Away** and **Disconnect**; and **Quit Soundstage**. The tooltip shows *Connected*, *Muted* or *Deafened*. On Linux your desktop needs a system tray (StatusNotifier / AppIndicator).
- **Minimize to tray on close.** Closing the window hides it and keeps you connected (voice keeps working). Click the tray icon or choose **Open Soundstage** to bring it back; **Quit Soundstage** disconnects, then quits. This keeps the tray icon on.
- **Global hotkeys.** Record **Global Toggle Mute**, **Global Toggle Deafen** and **Global Toggle Away** (none are set until you record them; **Clear** removes one). Use Ctrl, Alt or Super with a letter, digit or F-key, or an F-key alone (F1–F24). Bare keys, Shift+letter, Ctrl+A/C/V/X/Y/Z, Alt+F4, Super+L, duplicates and the overlay lock key are refused; a key another app already holds shows *Shortcut already in use by another app.* They are registered only while you are connected, released when you disconnect, clear them, turn them off or quit, and press the same Mute, Deafen and Away controls as the app, with the same safeguards. Global hotkeys work system-wide on Windows and X11; on Wayland the desktop compositor controls global shortcuts.
- **Start Soundstage when I log in.** Installed Windows builds only (it adds or removes Soundstage in Windows' startup apps); elsewhere the setting says *Available in installed Windows builds*.

## Auto-Away, mic clicks and the channel tree

- **Auto-Away** (**Voice settings → Notifications & Chat**, off by default): after 5, 10, 15 or 30 idle minutes Soundstage sets your TeamSpeak status to Away ("Idle"), and clears it as soon as you are back. Optionally also when your screen locks (Windows and macOS report this; on Linux it works where the desktop reports a locked session) and **Also mute mic on Auto-Away** (your microphone stays muted when you return, so it never goes live by itself). An Away you set yourself is never changed, and talking counts as activity. Idle time comes from your system; on Wayland desktops that don't report it, Soundstage uses your mouse and keyboard in its own window instead. Nothing is checked unless you are connected and the option is on.
- **Push-to-talk / Whisper mic clicks** (**Voice settings → Voice & Audio**, on by default): a short click (under 60 ms) when your push-to-talk or whisper key really opens your microphone and another when it closes, with different sounds for push to talk and whisper. Only you hear them, on your voice speakers; they are silent while deafened or muted. **Preview click** plays them.
- **Drag to move**: drag a member in the channel tree onto another channel. Dragging yourself switches channel (asking for the password of a protected channel). Dragging someone else asks the server to move them; it does so only if you have permission. A short drag is still a click, and **Esc** or dropping outside a channel cancels.
- **Collapsed channels are remembered** per server on this device and come back when you reconnect.

## Watching and sharing

Open the call and choose **Share** to select a window, screen or camera, then pick a resolution (1080p, 1440p or 4K), frame rate (15, 30 or 60 fps), a **Low**, **Medium** or **High** bitrate and a priority: **Balanced**, **Smooth motion** or **Sharp text**. The dialog shows the targets, for example `4K · 60 fps · High — up to 20 Mbps video · 256 kbps stereo audio`. At 60 fps, Low/Medium/High allow 2.5/5/10 Mbps at 1080p, 4/8/14 Mbps at 1440p and 6/12/20 Mbps at 4K; lower frame rates use less (never under 2 Mbps, and High keeps at least 10 Mbps, or 15 Mbps at 4K). Shared system audio is stereo Opus at 96–128 kbps (Low), 128–192 kbps (Medium) or 256 kbps (High). Presets only cap quality; they never upscale. Each viewer needs your approval.

**Lower stream audio while others talk** (Voice settings, 0–80 %, off by default) turns every watched stream down by that amount while someone you can hear is speaking and brings it back smoothly about 0.4 s after they stop. Each stream's own volume slider keeps its value; members you muted locally don't trigger it.

Every stream tile (in the main window and desktop pop-outs) also has a **Snapshot** camera button: click to save a native-resolution PNG (up to 4K `3840×2160`, encoded off the main thread in a Web Worker, never overwriting existing files) to `Downloads`, or **Shift+click** to copy it straight to your clipboard.

Streams travel over direct peer connections, which can reveal your IP address to the other party, so only share with people you trust. No external relay is configured, and some networks block direct connections.

On Wayland, choose one window or screen in your desktop's share dialog, then confirm its live preview in Soundstage. This needs PipeWire and a working desktop portal. Linux sharing currently sends video only. On Windows, optional system audio includes **all** desktop sounds, not just the chosen window.

Interoperability with streams from the official TeamSpeak 6 client is experimental and not verified.

## Channel files

Open the folder button in your current channel to browse its top-level files, upload a file or choose **Save as…**. You can also drop one file onto the channel chat or Files; Soundstage asks you to confirm before it uploads. Files are shared through the TeamSpeak server, not attached to private messages. Your server must allow file transfers, and protected channels can ask for the channel password again for each action.

Downloads go to a new local filename on a filesystem that supports hard links; Soundstage won't overwrite existing files. A cancelled upload can leave a partial file on the server. Refresh the list and ask a channel administrator to remove it if necessary.

## Privacy & Security

- **Blank first run.** No preselected server, empty fields and nothing remembered unless you turn on **Remember this server and nickname on this device**.
- **Nothing on the network before you connect.** The automated smoke test records a Chromium NetLog and the process's sockets on a fresh profile and fails on any network activity.
- **Encrypted identity.** Your TeamSpeak identity is encrypted with Windows data protection or your Linux keyring when available. Exported identity files are readable only by your account (`0600`).
- **Sandbox always on.** Renderers run in the Chromium sandbox with context isolation. Soundstage refuses to start without a working sandbox.
- **No saved passwords** and no saved chat history.
- **No accounts, telemetry or built-in servers.** Soundstage connects only to the server you enter.
- **Local-only browser view.** The browser pop-out listens on loopback only and uses a one-use ticket that expires after 30 seconds.

### Local data

Saved servers store an address and nickname, plus the optional alias and default channel name from **More options**, only after a successful connection, and only if you opted in. Never a server or channel password. Use **Edit** to change one and **Forget** to remove one. Collapsed channels are remembered under a salted hash of the server address, never the address itself, and only after you collapse or expand a channel. A default channel is joined once per connection and only when it exists, has no password and isn't already your channel; otherwise you stay where the server put you. Selecting a different server in the rail asks before disconnecting and opens the connection form; it never joins automatically. Disconnecting clears drafts. Treat sent messages as visible to recipients and potentially logged by the server.

A local TeamSpeak identity is created on first launch. Select **Identity** on the connection screen or in **Voice settings** to see its unique ID and security level, raise the level, export it, import one or start a new identity. Disconnect first to export, import or replace it. An exported file contains your private key: anyone who has it can use your identity, so keep it private.

When secure storage isn't available, the identity is kept in memory only and changes after a restart, which can affect your permissions on a server. If a saved identity can't be decrypted, for example because the keyring is locked, Soundstage leaves the file alone and explains how to recover.

Your profile is `%APPDATA%\Soundstage` on Windows and `~/.config/Soundstage` on Linux. It holds `identity.bin` and your saved servers and preferences, including per-member volumes keyed by unique ID (only the ones you changed, at most 200). Upgrading, reinstalling and uninstalling leave it in place; delete the folder yourself to remove all local data. The portable build uses the same profile: portable means no installer, not a portable identity. Don't share your profile folder.

## Build from source

Use a recent Node.js LTS (22.12 or later), npm and a graphical desktop. Linux needs the normal Electron runtime libraries and Chromium sandbox support. From the repository root:

```sh
npm ci --ignore-scripts
node node_modules/electron/install.js
npm start
```

For distribution builds, run `npm run windows` for the x64 NSIS installer and portable executable, or `npm run linux` on Linux x64 with `dpkg-deb` and `desktop-file-validate` (from `desktop-file-utils`) for the AppImage and Debian package. The Linux build checks the finished packages: desktop entries, root ownership, the setuid sandbox helper and no stray files. Output goes to `release/`. The first build downloads Electron and packaging tools. For an offline Linux build, set `ELECTRON_DIST_ZIP` to the pinned Linux x64 archive, `APPIMAGE_TOOLS_PATH` to the extracted AppImage tool directory and `ELECTRON_BUILDER_7ZIP_PATH` to the 7-Zip executable. No publishing credentials are required.

## Smoke testing

`npx electron scripts/smoke.cjs` opens the real window with a new temporary profile and never connects to a server. It checks the blank first-run screen, renderer isolation and sandboxing, WebCodecs Opus and VP8, and opens and closes **Identity** and **Voice settings** without touching the microphone. It runs the bundled noise filter on generated audio under the app's Content Security Policy and checks its delay and noise reduction. It also confirms that the page, IPC replies and profile files never contain the private key, and that nothing goes over the network. To check a built or installed copy the same way, run `node scripts/smoke.cjs --app=<path to the Soundstage executable>`. On Linux, run it under a display, for example with `xvfb-run -a`. A pass does not test audio hardware or a server connection.

For every push to `main` and every pull request, GitHub Actions runs the smoke test on Windows and Ubuntu, installs, opens and removes the Windows Setup build and the Debian package, and opens the AppImage. On a clean, disposable Windows x64 account, `scripts/windows-acceptance.ps1` also checks upgrade, rollback of a failed upgrade, Setup refusing to run while Soundstage is open, uninstall, and that the profile and unrelated files survive.

## Alpha status

Soundstage is an early community alpha. Server versions, permissions and audio hardware can affect compatibility.

- **Linux x64:** the source tree and the extracted AppImage and Debian package pass the smoke test with the sandbox on.
- **Windows x64:** packages build, install and launch in CI. Hands-on testing on native Windows machines (installer upgrades, audio devices and sharing) is in progress.
- **Unsigned builds:** expect SmartScreen warnings on Windows until code signing is in place.
- **Official client interop:** watching streams from, or sharing streams to, the official TeamSpeak 6 client is experimental and unverified.
- **Push-to-talk** works only while Soundstage is focused.

If a device disappears mid-call, Soundstage mutes you and shows **Microphone lost**, or shows **Speakers paused** until you pick an output again. Your operating system may briefly redirect audio to the default device before Soundstage notices, so mute and deafen before unplugging a headset during a private call.

## Contributing

`main.mjs` owns the Electron window and `identity-store.mjs` the local identity. `session.mjs` connects through [teamspeak-js](https://github.com/HoneyBBQ/teamspeak-js), `streams.mjs` carries stream signalling, and `preload.cjs` provides the renderer bridge. `ui/` contains the interface, including the AudioWorklet and WebCodecs Opus pipeline, the noise filter (`noise-filter.js`, with fastenhancer-web files copied unchanged into `ui/vendor/fastenhancer` by `scripts/vendor-fastenhancer.mjs`), the microphone test (`mic-test.js`), the stage (`theater.js`, `canvas-layout.js`) and pop-outs (`detached*`, `browser*`).

Please include your operating system, server version and steps to reproduce in issues. Remove addresses, names, credentials and personal media first. For voice changes, test with consenting peers on an isolated server and verify both transmission and playback. For UI changes, check normal and compact windows. Keep server and device choices configurable, and don't add a default service endpoint.

## License

[MIT](LICENSE) for Soundstage code and artwork. Third-party dependencies keep their own licenses; the bundled fastenhancer-web 0.1.1 files are MIT ([`ui/vendor/fastenhancer/LICENSE`](ui/vendor/fastenhancer/LICENSE)). TeamSpeak and Discord are trademarks of their respective owners; Soundstage is not affiliated with either.

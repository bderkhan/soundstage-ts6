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
| Windows x64 | `Soundstage-0.1.2-alpha.2-Setup-x64.exe` | Per-user installer with Start menu and desktop shortcuts |
| Windows x64 | `Soundstage-0.1.2-alpha.2-Portable-x64.exe` | No installer; unpacks to a temporary folder each time it starts |
| Debian / Ubuntu x64 | `soundstage-ts6_0.1.2~alpha.2_amd64.deb` | System package with the setuid Chromium sandbox helper |
| Linux x64 | `Soundstage-0.1.2-alpha.2.AppImage` | Single file; needs FUSE 2 and a working Chromium sandbox |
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
2. Choose a nickname, enter the server password if there is one, and select **Connect**. Your microphone starts muted.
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

- Server rail with opt-in saved servers, a collapsible channel tree, a **Ctrl+K** quick switcher and compact drawers for small windows.
- Rich chat: `**bold**`, `*italic*`, `~~strikethrough~~`, quotes, inline code and fenced code blocks with a **Copy** button. Copying a message keeps its formatting marks.
- An offline emoji picker (**Ctrl+E**) with search and recents. It loads nothing from the internet.
- Server chat, private messages with typing indicators, @-mention highlights and synthesized notification sounds you can turn off.
- Clickable web links are opt-in, and Soundstage asks before opening your browser. No link previews.
- **Voice settings** and **Identity** are available on the connection screen, before you join anything.

### Native TeamSpeak 6 protocol, no gateway

- Direct UDP voice and text through [teamspeak-js](https://github.com/HoneyBBQ/teamspeak-js), with Opus voice encoded and decoded through WebCodecs.
- Voice activity detection or push-to-talk with a key you choose (while Soundstage is focused).
- Push-to-whisper: hold a separate key to talk only to the members and channels you pick, in any channel.
- Channel files: browse, upload, download, or drop a file onto the chat. Soundstage asks before every upload.
- Channel and member actions from the right-click menu: create, edit, move or delete channels, read descriptions, and poke, move, kick or ban members. The server decides what you're allowed to do.
- **Server tools:** ban list and unban, bans by unique ID, server and channel groups, and privilege key redemption.
- On-demand **Connection info** with ping, packet loss and traffic. It polls only while open.
- Away status with a message, and per-member voice volume.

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
      <img src="docs/screenshots/stream-presets.png" alt="Share dialog listing windows with thumbnails and the Resolution, Frame rate and Optimize for presets">
      <p><b>Share presets.</b> Pick a window, screen or camera, then set resolution, frame rate and whether to favor motion or sharp text.</p>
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

Shortcuts work while a Soundstage window is focused. System-wide push-to-talk isn't available yet. Press **Ctrl+/** or **?** in the app for the full list.

| Where | Keys | Action |
| --- | --- | --- |
| Anywhere | **Ctrl+K** | Quick channel switcher |
| Anywhere | **Ctrl+/** or **?** | Show keyboard shortcuts |
| Anywhere | **Esc** | Close the nearest menu, panel or dialog. Never disconnects |
| Voice | **Right Ctrl** (hold, rebindable) | Push to talk, when Transmit is set to push-to-talk |
| Voice | **Right Alt** (hold, rebindable) | Push to whisper to your whisper list |
| Chat | **Enter** · **Shift+Enter** | Send · new line |
| Chat | **Ctrl+E** | Open or close the emoji picker |
| Members and channels | **Shift+F10** | Open the actions menu (same as right-click) |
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

## Watching and sharing

Open the call and choose **Share** to select a window, screen or camera, then pick a resolution (720p, 1080p or Source), frame rate (15, 30 or 60 fps) and whether to optimize for **Balanced**, **Smooth motion** or **Sharp text**. Presets only cap quality; they never upscale. Each viewer needs your approval.

Streams travel over direct peer connections, which can reveal your IP address to the other party, so only share with people you trust. No external relay is configured, and some networks block direct connections.

On Wayland, choose one window or screen in your desktop's share dialog, then confirm its live preview in Soundstage. This needs PipeWire and a working desktop portal. Linux sharing currently sends video only. On Windows, optional system audio includes **all** desktop sounds, not just the chosen window.

Interoperability with streams from the official TeamSpeak 6 client is experimental and not verified.

## Channel files

Open the folder button in your current channel to browse its top-level files, upload a file or choose **Save as…**. You can also drop one file onto the channel chat or Files; Soundstage asks you to confirm before it uploads. Files are shared through the TeamSpeak server, not attached to private messages. Your server must allow file transfers, and protected channels can ask for the channel password again for each action.

Downloads go to a new local filename on a filesystem that supports hard links; Soundstage won't overwrite existing files. A cancelled upload can leave a partial file on the server. Refresh the list and ask a channel administrator to remove it if necessary.

## Privacy & Security

- **Blank first run.** No preselected server, empty fields and nothing remembered unless you turn on **Remember address and nickname on this device**.
- **Nothing on the network before you connect.** The automated smoke test records a Chromium NetLog and the process's sockets on a fresh profile and fails on any network activity.
- **Encrypted identity.** Your TeamSpeak identity is encrypted with Windows data protection or your Linux keyring when available. Exported identity files are readable only by your account (`0600`).
- **Sandbox always on.** Renderers run in the Chromium sandbox with context isolation. Soundstage refuses to start without a working sandbox.
- **No saved passwords** and no saved chat history.
- **No accounts, telemetry or built-in servers.** Soundstage connects only to the server you enter.
- **Local-only browser view.** The browser pop-out listens on loopback only and uses a one-use ticket that expires after 30 seconds.

### Local data

Saved servers store an address and nickname only after a successful connection, and only if you opted in. Use **Forget** to remove one. Selecting a different server in the rail asks before disconnecting and opens the connection form; it never joins automatically. Disconnecting clears drafts. Treat sent messages as visible to recipients and potentially logged by the server.

A local TeamSpeak identity is created on first launch. Select **Identity** on the connection screen or in **Voice settings** to see its unique ID and security level, raise the level, export it, import one or start a new identity. Disconnect first to export, import or replace it. An exported file contains your private key: anyone who has it can use your identity, so keep it private.

When secure storage isn't available, the identity is kept in memory only and changes after a restart, which can affect your permissions on a server. If a saved identity can't be decrypted, for example because the keyring is locked, Soundstage leaves the file alone and explains how to recover.

Your profile is `%APPDATA%\Soundstage` on Windows and `~/.config/Soundstage` on Linux. It holds `identity.bin` and your saved servers and preferences. Upgrading, reinstalling and uninstalling leave it in place; delete the folder yourself to remove all local data. The portable build uses the same profile: portable means no installer, not a portable identity. Don't share your profile folder.

## Build from source

Use a recent Node.js LTS (22.12 or later), npm and a graphical desktop. Linux needs the normal Electron runtime libraries and Chromium sandbox support. From the repository root:

```sh
npm ci --ignore-scripts
node node_modules/electron/install.js
npm start
```

For distribution builds, run `npm run windows` for the x64 NSIS installer and portable executable, or `npm run linux` on Linux x64 with `dpkg-deb` and `desktop-file-validate` (from `desktop-file-utils`) for the AppImage and Debian package. The Linux build checks the finished packages: desktop entries, root ownership, the setuid sandbox helper and no stray files. Output goes to `release/`. The first build downloads Electron and packaging tools. For an offline Linux build, set `ELECTRON_DIST_ZIP` to the pinned Linux x64 archive, `APPIMAGE_TOOLS_PATH` to the extracted AppImage tool directory and `ELECTRON_BUILDER_7ZIP_PATH` to the 7-Zip executable. No publishing credentials are required.

## Smoke testing

`npx electron scripts/smoke.cjs` opens the real window with a new temporary profile and never connects to a server. It checks the blank first-run screen, renderer isolation and sandboxing, WebCodecs Opus and VP8, and opens and closes **Identity** and **Voice settings** without touching the microphone. It also confirms that the page, IPC replies and profile files never contain the private key, and that nothing goes over the network. To check a built or installed copy the same way, run `node scripts/smoke.cjs --app=<path to the Soundstage executable>`. On Linux, run it under a display, for example with `xvfb-run -a`. A pass does not test audio hardware or a server connection.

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

`main.mjs` owns the Electron window and `identity-store.mjs` the local identity. `session.mjs` connects through [teamspeak-js](https://github.com/HoneyBBQ/teamspeak-js), `streams.mjs` carries stream signalling, and `preload.cjs` provides the renderer bridge. `ui/` contains the interface, including the AudioWorklet and WebCodecs Opus pipeline, the stage (`theater.js`, `canvas-layout.js`) and pop-outs (`detached*`, `browser*`).

Please include your operating system, server version and steps to reproduce in issues. Remove addresses, names, credentials and personal media first. For voice changes, test with consenting peers on an isolated server and verify both transmission and playback. For UI changes, check normal and compact windows. Keep server and device choices configurable, and don't add a default service endpoint.

## License

[MIT](LICENSE) for Soundstage code and artwork. Third-party dependencies keep their own licenses. TeamSpeak and Discord are trademarks of their respective owners; Soundstage is not affiliated with either.

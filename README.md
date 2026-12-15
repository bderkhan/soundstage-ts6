<div align="center">

<img src="assets/icon.png" width="96" height="96" alt="Soundstage icon">

# Soundstage

**An independent, open-source desktop client for TeamSpeak 6 servers — built with the broadcast-grade On Air interface, simultaneous 4K multi-streaming, a built-in RAM-only replay buffer & clip editor, a local soundboard, and bring-your-own-key AI agents.**

Windows and Linux x64 · Open-source community alpha · MIT license

[Download](#download) · [What's Inside](#what-makes-soundstage-stand-out) · [Screenshots](#screenshots) · [In-App Updates](#upgrading--in-app-updates) · [Keyboard Shortcuts](#keyboard-shortcuts) · [Privacy & Security](#privacy--security) · [Build from Source](#build-from-source)

</div>

![Soundstage On Air in a voice lobby: server rail on the left, collapsible voice channels with active speaking indicators and the bottom-left voice dock, channel chat in the center, and the online member list on the right](docs/screenshots/hero-lobby.png)

> [!NOTE]
> Soundstage is an independent, open-source community project. It is not affiliated with or endorsed by TeamSpeak Systems or Discord. It is alpha software: read [Alpha status](#alpha-status) before you rely on it.

Connect directly to any TeamSpeak 6 server you choose. No account, no hosted gateway, no telemetry, and no official desktop client required.

---

## Download

**[Get the latest release (`v0.1.2-alpha.4`)](https://github.com/bderkhan/soundstage-ts6/releases/latest)**

| Platform | File | What it is |
| --- | --- | --- |
| Windows x64 | `Soundstage-0.1.2-alpha.4-Setup-x64.exe` | Per-user installer with safe atomic upgrades, Start menu & desktop shortcuts, and 1-click in-app updates |
| Windows x64 | `Soundstage-0.1.2-alpha.4-Portable-x64.exe` | Standalone executable; no installer required |
| Debian / Ubuntu x64 | `soundstage-ts6_0.1.2~alpha.4_amd64.deb` | System package with the root-owned setuid Chromium sandbox helper and desktop entry |
| Linux x64 | `Soundstage-0.1.2-alpha.4.AppImage` | Single-file package with atomic self-replacing in-app updates (needs FUSE 2 & sandbox) |
| All | `SHA256SUMS.txt` | SHA-256 checksums verified both manually and automatically by the in-app updater |

Verify your download before running it:
- **Linux:** `sha256sum -c SHA256SUMS.txt --ignore-missing`
- **Windows (PowerShell):** `Get-FileHash .\Soundstage-0.1.2-alpha.4-Setup-x64.exe -Algorithm SHA256`

### Upgrading & In-App Updates

- **Reinstalling or upgrading on Windows:** Run the new `Setup-x64.exe` directly over an older version. Setup verifies Soundstage is closed (waiting up to 15 s if launched by an update), stages the entire new build, verifies `app.asar`'s SHA-256 checksum, backs up the old files, atomically swaps in the new version, and removes the staging folder. If anything fails partway, it automatically restores the previous version. Your identities, saved servers, soundboard clips, and settings in `%APPDATA%\Soundstage` are never touched.
- **Upgrading on Linux:** Install the new `.deb` with `sudo apt install ./soundstage-ts6_*.deb` to replace `/usr/lib/soundstage-ts6` cleanly in place, or replace your `.AppImage` file.
- **In-app updates (TeamSpeak style):** Click **Updates** on the start screen or open **Settings → App → Updates** to check GitHub Releases on demand, or turn on **Check for updates on startup** (off by default so fresh launches make zero network requests). Every update downloads `SHA256SUMS.txt` first, verifies the streaming SHA-256 hash into a `0600` `.part` file, asks before disconnecting if you're in a voice call, and then:
  - **Windows Setup:** runs the new installer silently (`/S /LAUNCH`) and relaunches Soundstage automatically.
  - **Linux AppImage:** atomically swaps over your current `.AppImage` and relaunches.
  - **Windows Portable & `.deb`:** saves verified files safely without clobbering and gives you a one-click launch / `apt install` copy command.

### Quick Start

1. Enter your TeamSpeak 6 server's hostname or IP (with `:port` if non-default, e.g. `voice.example.org:12000`).
2. Choose a nickname, enter the server password if needed, and click **Connect**. You join ready to talk on voice activity (enable **Join servers muted** in Voice settings if you prefer starting muted).
3. Press **Ctrl+K** to jump channels, click **Voice Connected** to expand the stage, or open **Voice settings**, **Identity**, or **Clip editor** right from the start screen before connecting.

<details>
<summary>Blank first-run screen (empty fields, nothing remembered, zero background connections)</summary>
<br>
<img src="docs/screenshots/first-run.png" alt="Blank first-run connection screen with empty fields, an unchecked Remember option, and Identity, Voice settings, Updates and Clip editor buttons">
</details>

---

## Screenshots

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/hero-on-air.png" alt="Soundstage On Air in a multi-stream call: a game stream as the large program picture with a white name plate, a code editor and a music studio stream beside it, and the header tally rack showing Clip 3:00 and NOVA bugs">
      <p><b>Simultaneous 4K multi-streaming &amp; On Air tally.</b> Watch multiple streams at once in Grid, Spotlight, or Freeform Canvas with per-stream audio, pop-outs, and honest header tally indicators for recording and AI presence.</p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/soundboard-on-air.png" alt="Onyx true-black theme in a call with the Soundboard cart wall docked under the stage. The Countdown cart is playing to the channel in red with a countdown and progress bar, Stop all is red, and the header shows Board, Clip 3:00 and NOVA tally bugs">
      <p><b>Soundboard, on air.</b> Your own sounds, stored on your PC and sorted into categories. A cart turns red while it plays to the channel, and the header tally shows Board. Channel and Just me levels are separate. Shown in Onyx, the true-black theme.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/media-files-viewer.png" alt="Files tab of the side column listing 681 MB of channel files, largest first, with a kind meter and filters, while a channel video plays on the stage with Back to live stream, Edit a copy, Save to this PC and Delete from server">
      <p><b>Channel files and viewer.</b> See what takes space in a channel and sort it largest first. Play a file on the stage while the live stream keeps going in the multiview, one click from Back to live stream.</p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/editor-rundown.png" alt="Clip editor building a six-section montage from two recordings: program monitor, overview waveform with In and Out, a Rundown list with thumbnails and a proportional program strip">
      <p><b>Clip editor.</b> Mark In and Out, press Enter, and build a montage in the Rundown from several recordings. Reorder with drag or Alt+arrow keys, then save as H.265 where the PC supports it.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/ai-agents-studio.png" alt="Settings, AI agents: an agent named Nova with voice and text, a tested key, and a preview of how the channel sees it, with HEARS and AI bugs and the plain-text join notice">
      <p><b>AI agents, bring your own key.</b> Set up an agent with your own provider or a local server. The preview shows exactly what the channel will see: an AI label, a Hears bug while it listens, and a plain join notice.</p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/clip-that-ash.png" alt="Ash light theme, Settings, Clip That turned on: a 3:00 replay length, a full level meter, Voice and video from the stream you watch with party chat included, and a memory meter at 37 MB of a 1 GB limit">
      <p><b>Clip That, in memory only.</b> Keep the last 15 seconds to 8 minutes and save a clip after the moment happens. The buffer never touches your SSD. Shown in Ash, the light theme for bright rooms.</p>
    </td>
  </tr>
</table>

All screenshots come from the real packaged app on Linux connected to a disposable local test server. Names, channels, files, sounds, and messages are fictional; streams, clips, and sounds are generated test media, and the AI agent answers from a local test endpoint.

---

## What makes Soundstage stand out

### Broadcast-grade "On Air" interface
- **Three purpose-built themes:** **Dark** (broadcast navy), **Onyx** (true black for OLED), and **Ash** (a crisp light daylight-studio theme with a dark video wall — updated in `alpha.4`), plus Compact / Default / Spacious density, 90–120% chat font scaling, 12h/24h timestamps, and a resizable channel sidebar (196–340 px).
- **Honest header tally rack:** Live state is always visible at a glance with strict broadcast colour semantics — **red** only when recording, broadcasting, or sending audio to an AI agent; **green** when voice is live/speaking; **amber** when something needs your attention (muted, deafened, mic lost, errors). Zero glow, blur, emoji UI tells, or pulsing clutter.

### Simultaneous 4K multi-streaming, Freeform Canvas & Pop-Outs
- **Watch multiple streams at once:** **Grid** (equal tiles, drag-to-reorder), **Spotlight** (large program feed + filmstrip), or **Freeform Canvas** (drag anywhere, resize from all 4 corners/4 edges with 8 px magnetic snapping, picture-in-picture overlap, per-tile Fit/Fill).
- **1080p / 1440p / 4K up to 60 fps:** Low / Medium / High bitrate presets (up to 20 Mbps video + 256 kbps stereo Opus audio), priority modes (Balanced / Smooth motion / Sharp text), per-tile Stream Info, and native-resolution 4K **Snapshot** (click to save PNG, Shift+click to copy).
- **Per-app stream audio & echo fix:** Share just one app or game's audio without capturing your friends' voices — powered by a dedicated Windows WASAPI process-loopback helper (`soundstage-loopback.exe` + `restrictOwnAudio` echo guard) on Windows and PipeWire (`venmic`) on Linux, with a live audio level meter right in the Share dialog.
- **Pop-outs anywhere:** Detach one stream, a chosen subset, or the full stage into a native OS window (with its own Canvas/Grid/Spotlight, Keep on top, Full screen, Reattach) **or** a local loopback browser view in Chrome/Edge (one-time 30 s ticket, zero network exposure, single audio owner in the main window).

### "Clip That" — 8-minute RAM-only replay buffer
- **Zero SSD wear:** Keeps the last **15 seconds to 8 minutes** strictly in RAM (configurable `512 MB` / `1 GB` / `2 GB` cap, oldest chunks roll off automatically). Nothing is written to disk while armed, and leaving the channel or disconnecting wipes the buffer immediately.
- **Include party chat (default ON):** Mixes everyone in your voice channel plus your mic into video clips so reactions are always captured, with a single toggle in **Settings → Clip That** to switch it off for clean game-only video (automatically clearing the server recording indicator when buffering only your own game).
- **H.265 where supported:** Uses hardware GPU H.265 (`hvc1`) on supported Windows GPUs for small, crisp files (~32% smaller than H.264), falling back cleanly to AV1/VP9/H.264 on software hosts.
- **Save, auto-share, or jump straight to the editor:** Pick once after your first clip whether to save locally or auto-post to channel chat (changeable anytime in Settings), with clean `.oa-clip` cards in chat that never download until someone presses **Play**.

### Built-in Clip Editor ("Rundown")
- **Simple trimming & multi-clip montages:** Open recordings directly from Clip That, Channel Files (**Edit a copy**), local files, or drag-and-drop — even before connecting to a server.
- **Source & Program monitors:** Mark **In** (`I`) and **Out** (`O`), scrub waveforms, press **Enter** to add sections to the **Rundown**, split (`S`), duplicate, mute individual sections, and reorder with drag-and-drop or `Alt+Up/Down` with unlimited Undo/Redo and automatic project saving.
- **Hardware-accelerated saving:** Exports fast-start MP4s using GPU H.265 (`hvc1`) on Windows GPUs, AV1 fallback on Linux/CPU, or **Plays everywhere (H.264)**, with honest per-PC encoder info, live cancel, and inline H.265 decoding on *every* Soundstage client via the bundled `@hevcjs` WASM decoder.

### Channel Files, Space Manager & On-Stage Media Viewer
- **See what's eating server space:** The widened **Files** tab lists per-channel or server-wide files (`0` bytes downloaded on scan), breaks down space by Video / Clips / Images / Other, sorts **Largest first**, and supports multi-select batch deletion with honest reconciliation and folder-contents confirmation.
- **Play on the stage without leaving the call:** Videos (including H.265 via `@hevcjs` on Linux/non-HEVC PCs) and images play right on the stage on demand while live streams continue muted underneath — click **Back to live stream** to snap straight back, or **Edit a copy** to open the clip in the editor. Files >64 MB ask first and stream through an AES-256-CTR RAM-keyed encrypted cache (`ssmedia://`) wiped on close or disconnect.
- **One-click Admin Clip Permissions:** Server Tools includes **Clips and files** (plus a one-time first-connect prompt for admins) to let members upload clips without manually hunting TeamSpeak permission IDs — keeping delete off by default and restoring prior group permissions byte-for-byte if turned off.

### Local Soundboard Cart Wall
- **Broadcast-style cart wall:** Docked cleanly under the stage (`Ctrl+Shift+B`, dock button, or header `Board` tally) — never covering live video.
- **Up to 256 local sounds (2 GB total) on your PC:** Import `.wav`, `.ogg`, `.opus`, `.mp3`, `.flac`, or `.m4a` via picker or drag-and-drop, organize by colour-coded categories, trim start/end, set per-clip volume, and bind global slot hotkeys (`sb:1`..`sb:24` + **Stop all**).
- **Clean audio & honest gating:** Automatic `-16 LUFS` (BS.1770-4) loudness levelling, mixed *after* AI noise suppression so sound clips are never distorted by voice denoisers, separate Channel & Just me faders, and automatic local-only preview while muted or lacking channel talk power.

### Bring-Your-Own-Key (BYOK) AI Agents
- **Your keys, your providers:** Configure voice or text AI companions using your own API keys for **OpenAI**, **xAI**, **ElevenLabs**, **Anthropic**, or any **local/custom OpenAI-compatible server** (like Ollama). Keys are encrypted at rest via OS secure storage (`safeStorage`), pasted directly in the main process, and never exposed to renderer DOM or logs.
- **Transparent in every channel:** Summoned companions join as real TeamSpeak clients (`<Name> [AI]`) with an `AI` badge, native `client_is_recording=1` while listening, a red `<Name> hears` tally bug, a plain-text join notice visible to official TS6 clients too, owner **Stop / Mute / Dismiss** controls, and a live **"How #channel sees Agent"** preview + spend estimate in Settings.
- **Private Local Assistant:** Prefer not to summon a bot into the room? Use **Just me** for a private drawer with typed or Push-to-Ask answers played only to you, with an optional **Post to #channel** button per reply.

### Native TeamSpeak 6 protocol, Global Hotkeys & Streamer Mode
- **Direct native protocol:** Voice, channels, permissions, chat, file transfers, avatars, offline messages, whispers, and server administration directly over [teamspeak-js](https://github.com/HoneyBBQ/teamspeak-js) with WebCodecs Opus.
- **Global hold & Mouse 4/5 hotkeys:** System-wide Push-to-Talk, Push-to-Whisper, Clip That, Soundboard slots, and Mute/Deafen/Away — powered by an isolated input-hook utility process (`libuiohook`) on Windows/X11 and native `org.freedesktop.portal.GlobalShortcuts` on Wayland, with an interactive **Keybinds** tab and live **Test bind**.
- **Streamer Mode (`Ctrl+Alt+S`):** Automatically arms on whole-screen capture (opt-in), redacts server addresses, DMs, invite passwords, and API keys to clean dots, hides server banners, mutes notification chimes, and applies OS capture-exclusion where supported.
- **TS6 platform depth:** 1-click temporary invite links & `ts3server://` / `tsserver://` protocol handling (with 60 s clipboard auto-clear), built-in & custom TS6 channel/server/group icons & badges, opt-in server banners & host messages, phonetic nicknames/descriptions/complaints, multi-identity manager (up to 16 encrypted identities, selectable per saved server), local per-user aliases & private notes, customizable sound packs (Soundstage / Classic / Minimal + custom `.wav`/`.ogg`/`.mp3` per event), right-click user menu (0–200% UID-persistent volume + Mute for me + Manage Groups), AI voice noise suppression (`FastEnhancer` Tiny/Base), live mic test & soft-limiter, local voice recording, Auto-Away, desktop overlay, and system tray.

---

## Keyboard shortcuts

Press **Ctrl+/** or **?** inside Soundstage for the complete interactive shortcut sheet.

| Where | Keys | Action |
| --- | --- | --- |
| Anywhere | **Ctrl+K** | Quick channel switcher |
| Anywhere | **Ctrl+/** or **?** | Show keyboard shortcuts |
| Anywhere | **Ctrl+Alt+S** | Toggle Streamer Mode |
| Anywhere (in call) | **Ctrl+Shift+B** | Open or close the Soundboard cart wall |
| Anywhere | **Esc** | Close the nearest menu, sheet, viewer, or panel (never disconnects) |
| Voice | **Right Ctrl** (rebindable, in-app or global) | Push to talk (supports Mouse 3/4/5 with Global hold keys) |
| Voice | **Right Alt** (rebindable, in-app or global) | Push to whisper to your whisper list |
| Chat | **Enter** · **Shift+Enter** · **Ctrl+E** · **Ctrl+F** | Send · new line · offline emoji picker · search conversation |
| Members, channels, tiles | **Shift+F10** | Open context menu (same as right-click; Home jumps to volume slider) |
| Canvas (tile focused) | **Arrows** · **Shift+Arrows** · **PgUp/PgDn** | Move 10 px · resize 10 px · reorder z-stack |
| Clip Editor | **Space** · **J/K/L** · **I/O** · **Enter** · **S** · **Q** | Play/pause · shuttle · mark In/Out · add section · split · Source/Program |
| Clip Editor | **Alt+Up/Down** · **Ctrl+Z / Shift+Z** · **Ctrl+S** | Reorder rundown · undo/redo · open Save sheet |
| Desktop pop-out | **F11** · **Ctrl+Shift+T** · **Ctrl+W** | Full screen · keep on top (Win/X11) · reattach |
| System-wide (opt-in) | **Ctrl+Shift+O** + custom binds in Keybinds | Unlock overlay · global PTT / Whisper / Clip That / Soundboard / Mute / Deafen / Away |

---

## Privacy & Security

This program will not transfer any information to other networked systems unless specifically requested by the user or the person installing or operating it.

- **Blank first run & zero startup network:** Empty connection form, nothing remembered unless opted in, and the automated smoke test enforces **0 network sockets and an empty Chromium NetLog** on fresh profiles.
- **No accounts, no telemetry, no saved passwords:** Soundstage connects only to the TeamSpeak 6 server you type (and only to AI providers you explicitly configure with your own key, or GitHub Releases when you ask to check for updates).
- **Encrypted local stores (`0600`):** Identities (`identities.bin`) and AI keys (`ai-agents.bin`) are encrypted via Windows DPAPI or your Linux keyring (`safeStorage`), falling back honestly to memory-only when no keyring is unlocked.
- **Strict Chromium sandbox:** Always on with context isolation and strict Content Security Policy; Soundstage refuses to run without a working sandbox.
- **Ephemeral media caches:** Clip That buffers strictly in RAM (0 SSD writes); large >64 MB server previews use AES-256-CTR ciphertext with a RAM-only key swept on close, disconnect, crash, or startup.
- **Local data location:** `%APPDATA%\Soundstage` on Windows and `~/.config/Soundstage` on Linux. Upgrading, reinstalling, and uninstalling preserve your profile; delete the folder yourself to wipe all local data.
- **Third-party services (opt-in only):** If you enable update checks, Soundstage queries GitHub Releases (`api.github.com`, governed by the [GitHub Privacy Statement](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement)). If you configure a bring-your-own-key AI provider, requests go directly to the provider you choose under that provider's privacy policy.

### Code signing policy

Free code signing provided by [SignPath.io](https://signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).

- **Committers, reviewers, and approvers:** Repository owner [`@bderkhan`](https://github.com/bderkhan) (2FA enforced on GitHub and SignPath).
- **Build provenance:** Signed Windows release binaries are built exclusively from this public repository on GitHub-hosted Actions runners and require manual approval before signing.
- **Privacy:** As stated above, this program will not transfer any information to other networked systems unless specifically requested by the user or the person installing or operating it.

---

## Build from source

Requires Node.js LTS (`22.12+`), npm, and a graphical desktop.

```sh
npm ci --ignore-scripts
node node_modules/electron/install.js
npm start
```

- **Windows packages (NSIS Setup + Portable x64):** `npm run windows` (build the loopback helper first with `node scripts/build-native.mjs --win` if packaging from a fresh checkout).
- **Linux packages (AppImage + `.deb` x64):** requires `dpkg-deb`, `desktop-file-utils`, and `gcc-mingw-w64-x86-64` for cross-native verification:
  ```sh
  node scripts/build-native.mjs --venmic
  npm run linux
  ```
- **Automated checks:** `npm test` (privacy guard + ASAR checks), `node scripts/vendor-fastenhancer.mjs --check`, `node scripts/vendor-mediabunny.mjs --check`, and `npx electron scripts/smoke.cjs --password-store=basic` (source) or `node scripts/smoke.cjs --app=<executable>` (packaged). Every push runs cross-OS smoke, install, launch, and uninstall checks on Windows and Ubuntu in GitHub Actions.

---

## Alpha status

Soundstage is an active community alpha:
- **Linux x64:** Packaged builds pass end-to-end live testing against TeamSpeak Server 6.0.0-beta15 (voice, multi-stream, Soundboard, Clip That RAM-only + party chat, Media A + inline H.265 via `@hevcjs`, Editor B export, BYOK AI mock, Streamer Mode, and sandboxed smoke).
- **Windows x64:** Packages build, install, launch, pass smoke, and uninstall cleanly in Windows CI. Real-hardware testing on native Windows (GPU H.265 encoding, WASAPI per-app loopback audio, global Mouse 4/5 hooks, 125–150% DirectWrite DPI, and physical headsets) is actively in progress.
- **Unsigned builds:** Expect Microsoft Defender SmartScreen warnings on Windows until code signing is in place — verify `SHA256SUMS.txt` before running.
- **Official TS6 client stream interop:** Voice, chat, files, moderation, and AI join notices interoperate natively; video stream interop with the official TeamSpeak 6 client remains experimental.

---

## License & Third-Party Notices

[MIT](LICENSE) for Soundstage code and artwork. Bundled third-party components keep their own licenses:
- [`@honeybbq/teamspeak`](node_modules/@honeybbq/teamspeak/THIRD_PARTY_NOTICES.md) — native TeamSpeak protocol client
- [`fastenhancer-web`](ui/vendor/fastenhancer/LICENSE) `0.1.1` — MIT (bundled offline neural noise suppression)
- [`mediabunny`](ui/vendor/mediabunny/LICENSE) `1.66.7` & `@mediabunny/aac-encoder` `1.66.7` — MPL-2.0 wrapper + FFmpeg AAC WASM (`LGPL-2.1-or-later`, [`ui/vendor/mediabunny/licenses/ffmpeg/`](ui/vendor/mediabunny/licenses/ffmpeg/COPYING.LGPLv2.1))
- [`@hevcjs/core`](ui/vendor/hevcjs/core/LICENSE) `1.9.3` & [`@hevcjs/mediabunny-plugin`](ui/vendor/hevcjs/LICENSE) `0.2.0` — MIT (inline H.265 WASM decoder)
- [`uiohook-napi`](native/LICENSES/uiohook-napi.MIT.txt) `1.5.5` (MIT) & [`libuiohook`](native/LICENSES/libuiohook.LGPL-3.0.txt) (`LGPL-3.0-or-later`, [`GPL-3.0`](native/LICENSES/GPL-3.0.txt))
- [`venmic`](native/LICENSES/venmic.MPL-2.0.txt) `7.2.5` — MPL-2.0 (Linux PipeWire per-app audio capture)
- [`soundstage-loopback`](native/LICENSES/soundstage-loopback.txt) — MIT (Windows WASAPI process-loopback helper)
- **Archivo** variable font by Omnibus-Type — SIL Open Font License 1.1 ([`ui/fonts/OFL.txt`](ui/fonts/OFL.txt))

TeamSpeak and Discord are trademarks of their respective owners; Soundstage is not affiliated with either.

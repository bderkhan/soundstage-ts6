<div align="center">

<img src="assets/icon.png" width="96" height="96" alt="Soundstage icon">

# Soundstage

**An independent, open-source desktop client for TeamSpeak 6 servers — built with the broadcast-grade On Air interface, simultaneous 4K multi-streaming, hands-free RAM-only Clip That, an iMovie-style Clip Editor, a local soundboard, and bring-your-own-key 2026+ AI voice agents.**

Windows and Linux x64 · Open-source community alpha · MIT license

[Download](#download) · [What's Inside](#what-makes-soundstage-stand-out) · [Screenshots](#screenshots) · [In-App Updates](#upgrading--in-app-updates) · [Keyboard Shortcuts](#keyboard-shortcuts) · [Privacy & Security](#privacy--security) · [Build from Source](#build-from-source)

</div>

![Soundstage On Air in a voice lobby: server rail on the left, collapsible voice channels with active speaking indicators and the bottom-left voice dock, channel chat in the center, and the online member list on the right](docs/screenshots/hero-lobby.png)

> [!NOTE]
> Soundstage is an independent, open-source community project. It is not affiliated with or endorsed by TeamSpeak Systems or Discord. It is alpha software: read [Alpha status](#alpha-status) before you rely on it.

Connect directly to any TeamSpeak 6 server you choose. No account, no hosted gateway, no telemetry, and no official desktop client required.

---

## Download

**[Get the latest release (`v0.1.2-alpha.13`)](https://github.com/bderkhan/soundstage-ts6/releases/latest)**

| Platform | File | What it is |
| --- | --- | --- |
| Windows x64 | `Soundstage-0.1.2-alpha.13-Setup-x64.exe` | Per-user installer with safe atomic upgrades, Start menu & desktop shortcuts, and automatic in-app updates |
| Windows x64 | `Soundstage-0.1.2-alpha.13-Portable-x64.exe` | Standalone executable; no installer required |
| Debian / Ubuntu x64 | `soundstage-ts6_0.1.2~alpha.13_amd64.deb` | System package with the root-owned setuid Chromium sandbox helper and desktop entry |
| Linux x64 | `Soundstage-0.1.2-alpha.13.AppImage` | Single-file package with atomic self-replacing in-app updates (needs FUSE 2 & sandbox) |
| All | `SHA256SUMS.txt` | SHA-256 checksums verified both manually and automatically by the in-app updater |

Verify your download before running it:
- **Linux:** `sha256sum -c SHA256SUMS.txt --ignore-missing`
- **Windows (PowerShell):** `Get-FileHash .\Soundstage-0.1.2-alpha.13-Setup-x64.exe -Algorithm SHA256`

### Upgrading & In-App Updates

- **Reinstalling or upgrading on Windows:** Run the new `Setup-x64.exe` directly over an older version. Setup verifies Soundstage is closed (waiting up to 30 s if launched by an update), stages the entire new build, verifies `app.asar`'s SHA-256 checksum, backs up the old files, atomically swaps in the new version, and removes the staging folder. If anything fails partway, it automatically restores the previous version. Your identities, saved servers, soundboard clips, and settings in `%APPDATA%\Soundstage` are never touched.
- **Upgrading on Linux:** Install the new `.deb` with `sudo apt install ~/Downloads/soundstage-ts6_*.deb` (or wherever you saved it) to replace `/usr/lib/soundstage-ts6` cleanly in place, or replace your `.AppImage` file.
- **Updates, three ways (Settings → Behavior → Updates):**
  - **Automatic (default):** when Soundstage starts, one small Soundstage window shows Check, Download, Install, Start and then the app, with nothing to click and no installer window. The check gives up after 4 seconds; offline, rate-limited or stalled, Soundstage simply opens, and a download that is still running finishes in the background. While it runs, it looks again every 6 hours and installs what it found when you quit or at the next start.
  - **Download, then ask:** downloads in the background; you choose when to **Restart and update**.
  - **Manual:** no update request at all until you press **Check for updates**.
- **What each build can do:** Windows Setup and the Linux AppImage replace themselves (the AppImage file is swapped atomically). The Windows Portable app and the `.deb` can't: Soundstage saves the verified file to Downloads for you to open, and shows a copyable `sudo apt install <full path>` command for the `.deb`. Source runs update with `git pull`.
- **Always checked, never in the way:** every download is verified against the release's `SHA256SUMS.txt` (and GitHub's own digest) before it can be used; a file that doesn't match is deleted. Nothing restarts while you're connected to a server, at Windows sign-out, or in front of a TeamSpeak link you opened. An update that fails twice is left for you to start. Your identities, saved servers, saved passwords and settings are never touched.
- **What's new:** a page on Home with the highlights of each version, bundled with the app. It opens once after an update.

### Quick Start

1. On first run Home asks for your first server (later, the **+** at the bottom of the server rail). Enter your TeamSpeak 6 server's hostname or IP (with `:port` if non-default, e.g. `voice.example.org:12000`), a nickname and the server password if it has one. Soundstage keeps the server on the left and its password encrypted on this PC once the server accepts it (untick **Save password on this PC** to type it each time). Next time, click the server on the left to join; Soundstage never joins a server by itself. Right-click a server to edit, copy, or forget it; drag to reorder.
2. Click **Join**. Soundstage joins in **Browse** mode (voice off, zero audio sent or received) so you can see who is online and read chat first; click any voice channel to join voice, click **Leave voice** to drop back to Browse without disconnecting, or use **Become admin…** to import your existing official TeamSpeak identity or redeem a privilege key.
3. Press **Ctrl+K** to jump channels, **Ctrl+,** to search any setting, or open **Clip editor** right in the top bar without leaving your call.

<details>
<summary>First run: Home with the server rail, nothing joined, zero background connections</summary>
<br>
<img src="docs/screenshots/first-run.png" alt="First-run Home: the server rail on the left with Add a server, a Soundstage sidebar with Home and Clip editor, and an Add your first server form with empty address, nickname and password fields and Save password on this PC ticked">
</details>

---

## Screenshots

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/editor-imovie.png" alt="iMovie-style Clip Editor open in the Game Night | Clip editor tab: Soundstage Clips media browser on the top left, single viewer with Speed and Volume clip bar on the top right, magnetic timeline with slow-motion 0.5x tag along the bottom, while the server rail, channel tree and voice dock stay visible">
      <p><b>iMovie-style Clip Editor right in the top bar.</b> Auto-lists your <code>Videos/Soundstage Clips</code> folder, hover-skims thumbnails, drags onto a magnetic timeline with edge trim handles, snapping, pitch-preserved slow motion (0.1×–20×), reverse, freeze frames, right-click menus, and GPU export — without hiding your call.</p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/ai-agents-v2.png" alt="AI Agents v2 cascading right-click menu showing live status, Pause ($0), and the Model submenu with Newest 2026 voice models, retiring notices, Refresh list, and Custom model ID">
      <p><b>BYOK 2026+ AI voice agents with 1-click Pause &amp; live model switching.</b> Click your own AI anywhere to pause ($0, closes provider socket and turns TS6 audio off) or play; right-click for live filtered models across OpenAI Realtime, Google Gemini Live, xAI Grok Voice, ElevenLabs Realtime, SpicyAPI Live, OpenRouter, or custom <code>wss://</code> endpoints.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/hero-on-air.png" alt="Soundstage On Air in a multi-stream call with two simultaneous live game streams side by side, consistent 52 px top bar, and channel chat">
      <p><b>Simultaneous 4K multi-streaming &amp; On Air tally.</b> Watch multiple streams at once in Grid, Spotlight, or Freeform Canvas with per-stream audio, detached OS &amp; browser pop-outs, and honest header tally indicators.</p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/soundboard-panel.png" alt="Sound Deck open beside a voice call: tabs, square buttons with pictures, Countdown playing in red with its time left, and squares for Mute mic, Deafen, Clip That and Stop all">
      <p><b>Sound Deck.</b> Square buttons with your own pictures, tabs and one key per sound. The side panel (<code>Ctrl+Shift+B</code>), the pop-up over your game and the window on your second screen all show the same deck.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/settings-search-behavior.png" alt="Settings Search showing instant grouped results for startup across Behavior and Updates, with Ctrl+F shortcut and current values">
      <p><b>Instant Settings Search &amp; Behavior controls.</b> Press <code>Ctrl+,</code> anywhere to search all 11 Settings tabs in under 1 ms (with synonyms, typo tolerance, and keyboard landing), plus autostart, background launch, quit confirmation, and unified Keybinds.</p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/clip-that-ash.png" alt="Ash light theme showing Hands-free Clip That, Mark big moments, and the Moments header popover with real audio traces">
      <p><b>Hands-free Clip That &amp; Mark Big Moments (Ash light theme).</b> Offline WASM phrase spotter (zero network, zero mic latency) saves clips when you say &ldquo;Clip that&rdquo; with a 5 s Undo countdown, plus automatic RAM-only Moments shelf. Shown in Ash, the crisp light theme.</p>
    </td>
  </tr>
</table>

All screenshots come from the real app on Linux connected to a disposable local test server. Names, channels, files, sounds, and messages are fictional; streams, clips, and sounds are generated test media, and the AI agent answers from a local test endpoint.

---

## What makes Soundstage stand out

### Broadcast-grade "On Air" interface
- **Three purpose-built themes:** **Dark** (broadcast navy), **Onyx** (true black for OLED), and **Ash** (a crisp light daylight-studio theme with a dark video wall), plus Compact / Default / Spacious density, 90–120% chat font scaling, 12h/24h timestamps, and a resizable channel sidebar (196–340 px).
- **One unchanging 52 px top bar everywhere:** Same slots in every view (`Where / Tabs · Topic · Tally · Chat | People | Files | Sounds · Clip editor · ⋯`), **zero left-edge highlight stripes anywhere**, and an honest header tally rack (**red** only when recording, broadcasting, or sending audio to an AI; **green** when voice is live; **amber** when attention is needed).

### Simultaneous 4K multi-streaming, Freeform Canvas & Pop-Outs
- **Watch multiple streams at once:** **Grid** (equal tiles, drag-to-reorder), **Spotlight** (large program feed + filmstrip), or **Freeform Canvas** (drag anywhere, resize from all 4 corners/4 edges with 8 px magnetic snapping, picture-in-picture overlap, per-tile Fit/Fill).
- **1080p / 1440p / 4K up to 60 fps:** Low / Medium / High bitrate presets (up to 20 Mbps video + 256 kbps stereo Opus audio), priority modes (Balanced / Smooth motion / Sharp text), per-tile Stream Info, and native-resolution 4K **Snapshot** (click to save PNG, Shift+click to copy).
- **Per-app stream audio & echo fix:** Share just one app or game's audio without capturing your friends' voices — powered by a dedicated Windows WASAPI process-loopback helper (`soundstage-loopback.exe` + `restrictOwnAudio` echo guard) on Windows and PipeWire (`venmic`) on Linux, with a live audio level meter right in the Share dialog.
- **Pop-outs anywhere:** Detach one stream, a chosen subset, or the full stage into a native OS window (with its own Canvas/Grid/Spotlight, Keep on top, Full screen, Reattach) **or** a local loopback browser view in Chrome/Edge (one-time 30 s ticket, zero network exposure, single audio owner in the main window).

### "Clip That" — 8-minute RAM-only replay buffer
- **Zero SSD wear:** Keeps the last **15 seconds to 8 minutes** strictly in RAM (configurable `512 MB` / `1 GB` / `2 GB` cap, oldest chunks roll off automatically). Nothing is written to disk while armed, and leaving the channel or disconnecting wipes the buffer immediately.
- **Hands-free `"Clip that"` & `"Mark big moments"`:** Optional offline WASM keyword spotter (`Soundstage Clip Ears`, zero network sockets, zero mic latency) saves clips when you say `"Clip that"` with a 5-second Undo countdown (and global `clipKeep` keybind) plus inline `"Test it"`. Turn on **Mark big moments** to automatically bookmark up to 5 hype/laugh 30-second windows in RAM inside the neutral header `Moments` shelf.
- **Include party chat (default ON):** Mixes everyone in your voice channel plus your mic into video clips so reactions are always captured, with a single toggle in **Settings → Clip That** to switch it off for clean game-only video (automatically clearing the server recording indicator when buffering only your own game).
- **H.265 where supported:** Uses hardware GPU H.265 (`hvc1`) on supported Windows GPUs for small, crisp files (~32% smaller than H.264), falling back cleanly to AV1/VP9/H.264 on software hosts.
- **Save, auto-share, or jump straight to the editor:** Pick once after your first clip whether to save locally or auto-post to channel chat (changeable anytime in Settings), with clean `.oa-clip` cards in chat that never download until someone presses **Play**.

### Built-in iMovie-style Clip Editor (Top-Bar Tab)
- **No confusing Source/Program modes:** Opens right inside the top bar (`Game Night | Clip editor ×`) while keeping your server rail, channel list, and voice controls visible (`Ctrl+Tab` switches tabs, `Ctrl+W` closes the editor tab).
- **Auto-populated Media Browser:** Lists every recording in `Videos/Soundstage Clips` automatically (with live refresh when Clip That saves), hover-to-skim posters, click to play full unedited clips, multi-file drag-and-drop (up to 32 files), and Open/Save dialogs defaulting straight to your clips folder.
- **Magnetic Timeline, Slow Motion & Right-Click Menus:** Drag clip edges directly to trim with magnetic snapping and ripple delete, right-click anywhere for **Split** (`Ctrl+B`), **Trim to playhead**, **Speed** (`0.1×`–`20×` with pitch-preserved **Keep voices natural** powered by `signalsmith-stretch`), **Reverse**, **Add freeze frame** (`Alt+F`), **Instant replay**, **Detach audio**, and **Volume & fades**, then export hardware-accelerated H.265/AV1/H.264 MP4s.

### Channel Files, Space Manager & On-Stage Media Viewer
- **See what's eating server space:** The widened **Files** tab lists per-channel or server-wide files (`0` bytes downloaded on scan), breaks down space by Video / Clips / Images / Other, sorts **Largest first**, and supports multi-select batch deletion with honest reconciliation and folder-contents confirmation.
- **Play on the stage without leaving the call:** Videos (including H.265 via `@hevcjs` on Linux/non-HEVC PCs) and images play right on the stage on demand while live streams continue muted underneath — click **Back to live stream** to snap straight back, or **Edit a copy** to open the clip in the editor. Files >64 MB ask first and stream through an AES-256-CTR RAM-keyed encrypted cache (`ssmedia://`) wiped on close or disconnect.
- **One-click Admin Clip Permissions:** Server Tools includes **Clips and files** (plus a one-time first-connect prompt for admins) to let members upload clips without manually hunting TeamSpeak permission IDs — keeping delete off by default and restoring prior group permissions byte-for-byte if turned off.

### Sound Deck
- **Square buttons for your sounds:** Tabs, colours and pictures (PNG, JPG, WebP, moving GIFs or 16 built-in ones). Drag squares where you want them, pull the edge for more, or pick a size such as 5 × 5 or 10 × 10.
- **Over your game or on another screen:** One key opens the deck over a borderless game; click a sound and it closes again. Pin it, or pop it out to a second monitor. The same deck is in the side panel (`Ctrl+Shift+B`) and in Settings. On Windows, Soundstage briefly presses a spare key (normally F22) to come in front of a game, so don't use that key for something in another app.
- **One key per sound:** Click a sound, press a key. Conflicts name what has the key. Sound keys have their own switch and never wake your other global keys.
- **Controls next to sounds:** Mute, Deafen, Away, Stop all, Clip That, Record, AI agents, push-to-whisper, whisper sets and channels, each showing its live state.
- **Your sounds, on your PC:** Add as many .wav, .ogg, .opus, .mp3, .flac or .m4a files as your disk holds, up to 24 MB each, by picker or drag and drop. Give each one its own key, colour, volume and trim.
- **Clean audio and honest state:** Automatic `-16 LUFS` (BS.1770-4) loudness levelling, mixed *after* AI noise suppression so sounds are never distorted by voice denoisers, and separate sliders for what the channel hears and what you hear. If a sound can't go out, the deck says why.

### Bring-Your-Own-Key (BYOK) AI Agents
- **2026+ voice models & protocol families:** Configure voice or text AI companions with your own API keys for **OpenAI Realtime** (`gpt-realtime-2.1-mini` / `gpt-realtime-2.1`), **Google Gemini Live** (`gemini-4-live`), **xAI Grok Voice** (`grok-voice-latest` with native 30-min resume), **ElevenLabs Realtime** (`eleven_realtime_v1_mini`, `scribe_v3_live`, `eleven_v4_turbo`), **Cartesia** (`sonic-3.6`), **SpicyAPI** (`spicy-live-2` live calls, `spicy-voice-3-flash` streaming speech with inline tags like `[whispers]`, `spicy-transcribe-1`, `spicy-companion-1` chat; one key for the whole agent), **Anthropic**, **OpenRouter Realtime**, **Azure OpenAI**, or any **custom `wss://` Realtime / OpenAI-compatible server** (like Ollama). Live per-key model discovery + `"Custom model ID…"` works with newly released models on day one.
- **1-click `$0` Pause/Play & instant empty-channel leave:** Click your own AI anywhere (tree, People, stage tile, persistent `Nova paused` rack bug, or drawer) to pause — closing the provider socket immediately (`$0` billing) and setting TeamSpeak hardware off + Away `"Paused"`. When nobody active (non-Away, non-Deafened, non-Browse human) remains in the channel, the AI stops billing and leaves immediately.
- **Group-chat floor lock & cascading right-click menu:** Holds the floor while speaking in group calls so laughs and cross-talk never cut it off, cancels cleanly on `"<Name>, stop"` / click / global `aiToggle` hotkey, includes a tunable follow-up window (0–8 s, default 4 s), and offers a full cascading right-click menu (**Pause/Play**, **Model ›**, **API key ›**, **Voice ›**, **Group chat ›**, **Listens to ›**, **Who can ask ›**, **Mode ›**, **Reset**, **Dismiss**) plus `"Treat as bot"` for other bots.
- **Private Local Assistant:** Prefer not to summon a bot into the room? Use **Just me** for a private drawer with typed or Push-to-Ask answers played only to you, with an optional **Post to #channel** button per reply.

### Native TeamSpeak 6 protocol, Global Hotkeys & Streamer Mode
- **Direct native protocol & Browse mode:** Voice, channels, permissions, chat, file transfers, avatars, offline messages, whispers, and server administration directly over [teamspeak-js](https://github.com/HoneyBBQ/teamspeak-js) with WebCodecs Opus. Connects in **Browse** mode (zero voice traffic until you click a channel) with separate **Leave voice** (stays connected) and **Disconnect** controls, 1-click read-only import of your existing official TeamSpeak identity (`settings.db` or `.ini`), **Become admin…**, and full right-click admin menus.
- **Channel and server pins:** Pin a message or a link for a whole channel or the entire server and give it any emoji, a typed or pasted symbol, or a small image as its button; the buttons sit at the top right of the chat, and everything else (the list, adding, editing, icon search) lives in one compact scrollable dropdown under the pin. An https link opens in your browser right away and its tooltip shows the full address; other links ask first. TeamSpeak 6 has no pin API, so pins are stored as small files in the channel's Files (server pins in the default channel's): anyone who can read those files can see them, only people the server lets upload files there can change them, and other Soundstage users see changes live.
- **Settings → Behavior & Instant Settings Search (`Ctrl+,`):** Launch on sign-in, on by default for installed copies with the window open (Windows Setup, Linux `.deb` and AppImage XDG autostart; choose Open in the background or Stay closed and Soundstage keeps that choice across restarts and updates; not offered in the Portable app), live quit confirmation dialog, Auto-Away, dedicated **Overlay** tab, unified **Keybinds** master, and instant local search across all 11 Settings tabs (`Ctrl+,`, `Ctrl+F`, `/`, zero private data indexed).
- **Global hold & Mouse 4/5 hotkeys:** System-wide Push-to-Talk, Push-to-Whisper, Clip That, a key for each sound, and Mute/Deafen/Away — powered by an isolated input-hook utility process (`libuiohook`) on Windows/X11 and native `org.freedesktop.portal.GlobalShortcuts` on Wayland, with an interactive **Keybinds** tab and live **Test bind**.
- **Streamer Mode (`Ctrl+Alt+S`):** Automatically arms on whole-screen capture (opt-in), redacts server addresses, DMs, invite passwords, and API keys to clean dots, hides server banners, mutes notification chimes, and applies OS capture-exclusion where supported.
- **TS6 platform depth:** 1-click temporary invite links & `ts3server://` / `tsserver://` protocol handling (with 60 s clipboard auto-clear), built-in & custom TS6 channel/server/group icons & badges, opt-in server banners & host messages, phonetic nicknames/descriptions/complaints, multi-identity manager (up to 16 encrypted identities, selectable per saved server), local per-user aliases & private notes, customizable sound packs (Soundstage / Classic / Minimal + custom `.wav`/`.ogg`/`.mp3` per event), right-click user menu (0–200% UID-persistent volume + Mute for me + Manage Groups), AI voice noise suppression (`FastEnhancer` Tiny/Base), live mic test & soft-limiter, local voice recording, Auto-Away, desktop overlay, and system tray.

---

## Keyboard shortcuts

Press **Ctrl+/** or **?** inside Soundstage for the complete interactive shortcut sheet.

| Where | Keys | Action |
| --- | --- | --- |
| Anywhere | **Ctrl+K** | Quick channel switcher |
| Anywhere | **Ctrl+,** | Open Settings with Search focused (`Ctrl+F` or `/` inside Settings) |
| Anywhere | **Ctrl+/** or **?** | Show keyboard shortcuts |
| Anywhere | **Ctrl+Alt+S** | Toggle Streamer Mode |
| Anywhere (in call) | **Ctrl+Shift+B** | Open or close the `Sounds` side panel |
| Anywhere | **Ctrl+Tab** · **Ctrl+W** | Switch channel ↔ Clip editor tab · close active Clip editor tab |
| Anywhere | **Esc** | Close the nearest menu, sheet, viewer, or panel (never disconnects or closes editor tab) |
| Voice | **Right Ctrl** (rebindable, in-app or global) | Push to talk (supports Mouse 3/4/5 with Global hold keys) |
| Voice | **Right Alt** (rebindable, in-app or global) | Push to whisper to your whisper list |
| Voice | Your choice per set (Keybinds > Whisper sets) | Hold to whisper to a saved set of people and rooms, like Squad |
| Chat | **Enter** · **Shift+Enter** · **Ctrl+E** · **Ctrl+F** | Send · new line · offline emoji picker · search conversation |
| Members, channels, tiles | **Shift+F10** | Open context menu (same as right-click; Home jumps to volume slider) |
| Canvas (tile focused) | **Arrows** · **Shift+Arrows** · **PgUp/PgDn** | Move 10 px · resize 10 px · reorder z-stack |
| Clip Editor | **Space** · **J/K/L** · **E / W** · **Ctrl+B** · **[ / ]** | Play/pause · shuttle · append/insert clip · split at playhead · trim start/end |
| Clip Editor | **Ctrl+R** · **Alt+F** · **Ctrl+Alt+B** · **Shift+M** · **Ctrl+E** | Speed / slow-mo · add freeze frame · detach audio · snapping · Save video |
| Desktop pop-out | **F11** · **Ctrl+Shift+T** · **Ctrl+W** | Full screen · keep on top (Win/X11) · reattach |
| Main window or desktop pop-out | **Ctrl+Shift+G** | Gather windows: every desktop pop-out back onto the main window's screen (Win/X11) |
| System-wide (opt-in) | **Ctrl+Shift+O** + custom binds in Keybinds | Unlock overlay · global PTT / Whisper / Clip That / Keep clip local / Soundboard / AI Pause/Play / Mute / Deafen / Away |

---

## Privacy & Security

This program will not transfer any information to other networked systems unless specifically requested by the user or the person installing or operating it, except the automatic update check described below, which you can turn off.

- **Blank first run, one network request at startup:** Home with an empty Add form and no server contacted until you click one. The only automatic connection is the update check to GitHub Releases (choose Manual in Settings → Behavior to stop it). The automated smoke test proves the update check goes only to its (test) release address and otherwise enforces **0 network sockets and an empty Chromium NetLog** on fresh profiles; `SOUNDSTAGE_UPDATES=off` disables automatic updates for one run (used by offline tests) without changing your setting.
- **No accounts, no telemetry:** Soundstage connects only to the TeamSpeak 6 servers you add, to GitHub Releases for updates (no personal data, a normal HTTPS request with a `Soundstage/<version>` user agent), and to AI providers you explicitly configure with your own key.
- **Encrypted local stores (`0600`):** Identities (`identities.bin`), AI keys (`ai-agents.bin`), and saved server/channel passwords (`server-passwords.bin`, saved by default once a server accepts them; untick **Save password on this PC** to keep one out) are encrypted via Windows DPAPI or your Linux keyring (`safeStorage`) in the main process only, falling back honestly to memory-only when no keyring is unlocked.
- **Strict Chromium sandbox:** Always on with context isolation and strict Content Security Policy; Soundstage refuses to run without a working sandbox.
- **Ephemeral media caches:** Clip That buffers strictly in RAM (0 SSD writes); large >64 MB server previews use AES-256-CTR ciphertext with a RAM-only key swept on close, disconnect, crash, or startup.
- **Local data location:** `%APPDATA%\Soundstage` on Windows and `~/.config/Soundstage` on Linux. Upgrading, reinstalling, and uninstalling preserve your profile; delete the folder yourself to wipe all local data.
- **Third-party services:** Unless you choose Manual updates, Soundstage queries GitHub Releases (`api.github.com`, and GitHub's release download hosts when a new version exists; governed by the [GitHub Privacy Statement](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement)). If you configure a bring-your-own-key AI provider, requests go directly to the provider you choose under that provider's privacy policy.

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
- **Automated checks:** `npm test` (privacy guard + ASAR checks + Settings Search), `bash scripts/no-left-bars.sh ui`, `node scripts/vendor-fastenhancer.mjs --check`, `node scripts/vendor-mediabunny.mjs --check`, `node scripts/vendor-stretch.mjs --check`, `node scripts/vendor-clip-ears.mjs --check`, and `npx electron scripts/smoke.cjs --password-store=basic` (source) or `node scripts/smoke.cjs --app=<executable>` (packaged). Every push runs cross-OS smoke, install, launch, and uninstall checks on Windows and Ubuntu in GitHub Actions.

---

## Alpha status

Soundstage is an active community alpha:
- **Linux x64:** Packaged builds pass end-to-end live testing against TeamSpeak Server 6.0.0-beta15 (Browse mode, admin/identity import, encrypted saved passwords, voice, multi-stream, `Sounds` panel, hands-free Clip That & Moments, Media viewer + inline H.265 via `@hevcjs`, iMovie Clip Editor + pitch-preserved slow-mo export, BYOK AI Agents v2 mock, Behavior/Settings Search, Streamer Mode, and sandboxed smoke).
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
- [`signalsmith-stretch`](ui/vendor/signalsmith-stretch/LICENSE) `1.3.2` — MIT (pitch-preserved audio time-stretching for slow-motion & speed)
- [`sherpa-onnx`](vendor/clip-ears/sherpa-onnx/LICENSE) & [`kws-model`](vendor/clip-ears/kws-model/LICENSE) (Apache-2.0) + [`opus-decoder`](vendor/clip-ears/opus-decoder/LICENSE) (MIT / BSD-3-Clause libopus) — offline WASM keyword spotting for hands-free Clip That and AI stop phrases
- [`uiohook-napi`](native/LICENSES/uiohook-napi.MIT.txt) `1.5.5` (MIT) & [`libuiohook`](native/LICENSES/libuiohook.LGPL-3.0.txt) (`LGPL-3.0-or-later`, [`GPL-3.0`](native/LICENSES/GPL-3.0.txt))
- [`venmic`](native/LICENSES/venmic.MPL-2.0.txt) `7.2.5` — MPL-2.0 (Linux PipeWire per-app audio capture)
- [`soundstage-loopback`](native/LICENSES/soundstage-loopback.txt) — MIT (Windows WASAPI process-loopback helper)
- **Archivo** variable font by Omnibus-Type — SIL Open Font License 1.1 ([`ui/fonts/OFL.txt`](ui/fonts/OFL.txt))

TeamSpeak and Discord are trademarks of their respective owners; Soundstage is not affiliated with either.

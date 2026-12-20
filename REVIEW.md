# Reviewing a Soundstage change

A review answers one question: will this change break Soundstage for someone
who installs it on Windows or Linux and talks on a TeamSpeak server? Report
what would break, not what you would have written differently.

## What counts as a failure

- **Privacy.** Anything `scripts/privacy-guard.cjs` would reject, or a way
  around it: agent notes, keys, tokens, home or user paths, private hostnames
  or addresses in tracked files, history or the packaged `app.asar`. Key
  material or a server password reaching the renderer.
- **Packaging.** A new main-process module that is not listed in
  `package.json` `build.files`. The source run works and the installed app
  dies on import. Repo docs and scripts must stay out of the package.
- **IPC seams.** A new IPC namespace missing from `SEAMS` in `main.mjs`, from
  `provide()` in the window setup, or from `preload.cjs` (`gated()`). An
  identity, file or export operation that runs without a live user gesture.
- **Renderer safety.** `innerHTML` (or similar) with text from a server, a
  user or a file; a loosened CSP; sandbox or context isolation turned off;
  network or storage access added to the page.
- **Windows and Linux parity.** Behaviour that only works on one OS when it
  lives in shared session, voice, stream or UI code. OS-specific code belongs
  behind a platform check, with the other OS still working.
- **Voice and protocol.** Work on the main thread or the audio path that can
  stall voice, Opus frames dropped or reordered, or a reconnect that leaves
  talk, mute or channel state wrong.
- **UI.** One-edge stripes (`scripts/no-left-bars.sh`), colour literals where
  a theme token exists, emoji in system notices, state that the UI shows but
  the server does not have.
- **Tests and checks.** A change to a check, a test or a pinned digest in the
  same change as the code it judges, without a stated reason. The files that
  decide pass or fail are listed in `.github/CODEOWNERS`.
- **Servers.** Code or tests that talk to a real server by default. Labs use
  a disposable local server on loopback.

## How to report

- Every finding gives `file:line`, what breaks for the user, and how to see it
  (a command, a check, or steps in the app).
- Order findings by harm. Say plainly when you are unsure.
- At most five nits (style, naming, wording), marked `nit:`. Leave the rest.
- `bash scripts/check.sh` must pass; paste its last lines when it does not.

## Rounds

One review per batch of changes, two at most. The second round checks the
fixes for the first round's findings and anything they broke; it does not
open new questions of taste.

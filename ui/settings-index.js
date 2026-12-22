// Settings search index (design-settings-search-027, audited against the
// live Settings DOM of Wave 027). DATA ONLY: our own copy and synonyms. Never
// read user data into this file or into search results (device names, server
// names/addresses, sound names, agent names, key labels, folder paths, notes,
// passwords, API keys, agent prompts, nicknames). Values shown in results
// come from the `v` allowlist in settings-search.js, read from our own
// controls.
//
// Entry fields
//   id    unique search id (stable; the acceptance queries name it)
//   tab   tab key (TABS below)        sec   section heading (our copy) or ''
//   t     title (results line 1)      tl    Linux title, when the words differ
//   secl  Linux section, when different
//   d     one-line description (results line 3; searched at low weight)
//   a     aliases: words people use that our copy doesn't
//   o     option labels (choice settings), searched
//   k     kind: 'page' (lands on the tab top) | 'set' (default) | 'opt' (one
//         choice of a choice setting `<parent id>-<x>`; lands on that choice)
//         | 'info' (not in Settings; never jumps) | 'agent' (set per AI agent)
//   v     value kind shown at the right of the row: 'switch' | 'check' |
//         'choice' | 'range' | 'keys' | absent (private or not meaningful)
//   req   id of the switch/choice this setting only shows or works under
//   reqt  sentence shown when `req` is off (results row + landing note)
//   gate  platform/install gate (see settings-search-core.js gateOf)
//   land  id of the entry to land on when this one isn't on screen here
//   p     small boost (0-3) for the canonical answer to a common word
// Anchors in the live DOM (checked by scripts/test-settings-search.cjs):
//   at    the real element id of the control (focus target) or of the row
//   row   the real element id of the row to ring, when it isn't the nearest
//         row around `at` ('=' rings `at` itself)
//   open  id of a UI-only button that opens the sub-view holding `at`
//   note  landing note after the bold title, when `at` only leads there
export const TABS = [
  {key: 'voice', name: 'Voice and audio', icon: 'mic', tab: 'settingsTabVoice'},
  {key: 'keybinds', name: 'Keybinds', icon: 'keyboard', tab: 'settingsTabKeybinds'},
  {key: 'soundboard', name: 'Soundboard', icon: 'audio-lines', tab: 'settingsTabSoundboard'},
  {key: 'clip', name: 'Clip That', icon: 'history', tab: 'settingsTabClip'},
  {key: 'recording', name: 'Recording', icon: 'disc-3', tab: 'settingsTabRecording'},
  {key: 'agents', name: 'AI agents', icon: 'bot', tab: 'settingsTabAgents'},
  {key: 'streamer', name: 'Streamer Mode', icon: 'shield', tab: 'settingsTabStreamer'},
  {key: 'appearance', name: 'Appearance', icon: 'eye', tab: 'settingsTabAppearance'},
  {key: 'behavior', name: 'Behavior', icon: 'power', tab: 'settingsTabBehavior'},
  {key: 'chat', name: 'Notifications and chat', icon: 'bell-off', tab: 'settingsTabChat'},
  {key: 'overlay', name: 'Overlay', icon: 'layers', tab: 'settingsTabOverlay'},
  {key: 'account', name: 'Account', icon: 'user-round', tab: 'settingsTabAccount'},
  {key: 'elsewhere', name: 'Not in Settings', icon: 'square-arrow-out-up-right', tab: null},
]

// Words that mean the same thing everywhere. Each group is one concept; a
// query phrase from a group also matches the others (at 0.9).
export const CONCEPTS = [
  ['push to talk', 'ptt', 'pushtotalk', 'push 2 talk', 'hold to talk'],
  ['voice activity', 'vad', 'voice activation', 'open mic'],
  ['microphone', 'mic', 'mike'],
  ['speakers', 'headphones', 'headset', 'output', 'playback'],
  ['hotkey', 'hotkeys', 'hot key', 'shortcut', 'shortcuts', 'keybind', 'keybinds', 'keybinding', 'key binding', 'bind', 'binds'],
  ['startup', 'start up', 'autostart', 'auto start', 'boot', 'on boot', 'login', 'log in', 'sign in', 'logon', 'launch at login', 'run at startup'],
  ['tray', 'system tray', 'notification area', 'taskbar'],
  ['minimize', 'minimise', 'minimized', 'minimised', 'minimizing'],
  ['dark mode', 'night mode', 'dark theme'],
  ['light mode', 'light theme', 'day mode', 'white theme', 'bright mode'],
  ['theme', 'color scheme', 'colour scheme', 'skin'],
  ['noise suppression', 'noise cancellation', 'noise cancelation', 'noise canceling', 'noise cancelling', 'noise reduction', 'noise removal', 'denoise', 'noise filter'],
  ['away', 'afk', 'idle', 'brb', 'inactive'],
  ['update', 'updates', 'upgrade', 'new version', 'updater'],
  ['do not disturb', 'dnd', 'quiet mode', 'focus mode'],
  ['gpu', 'graphics card', 'video card', 'hardware encoding', 'hardware acceleration', 'nvenc', 'amf', 'quicksync', 'quick sync'],
  ['h265', 'hevc', 'h 265', 'x265'],
  ['h264', 'avc', 'h 264', 'x264'],
  ['api key', 'api keys', 'apikey', 'token', 'byok', 'secret key'],
  ['soundboard', 'sound board', 'sfx', 'sound effects', 'soundpad'],
  ['clip', 'clips', 'replay', 'instant replay', 'shadowplay', 'highlights'],
  ['streamer', 'streamer mode', 'stream mode', 'streaming mode'],
  ['party chat', 'voice chat', 'comms'],
  ['test', 'check', 'try'],
  ['volume', 'loudness', 'loud'],
  ['overlay', 'in game overlay', 'ingame overlay', 'hud'],
  ['notification', 'notifications', 'alert', 'alerts'],
  ['avatar', 'profile picture', 'pfp', 'picture', 'photo'],
  ['nickname', 'username', 'display name', 'name'],
  ['password', 'passwords', 'passcode', 'pw'],
]

export const ENTRIES = [
  // ---------------------------------------------------------- Voice and audio
  {id: 'p-voice', tab: 'voice', k: 'page', t: 'Voice and audio', d: 'Your microphone and speakers, how you transmit, and how voice is processed before anyone hears it.', a: ['audio', 'sound', 'voice settings', 'devices', 'audio settings']},
  {id: 'headsetRoute', tab: 'voice', sec: 'Headset', t: 'Headset', d: 'Use only one headset for both microphone and speakers, or follow the system default.', o: ['Only this headset', 'Follow system'], a: ['headset', 'usb headset', 'bluetooth headset', 'default device', 'follow system', 'only this headset', 'switch headset'], v: 'choice', p: 3, at: 'headsetRoute'},
  {id: 'outputTest', tab: 'voice', sec: 'Headset', t: 'Play test sound', d: 'Plays a short sound, left then right, on the speakers you chose.', a: ['test speakers', 'speaker test', 'test headphones', 'test tone', 'test sound', 'left right test'], at: 'outputTest'},
  {id: 'input', tab: 'voice', sec: '', t: 'Microphone', d: 'Device labels appear after microphone access. Switching microphones mutes you.', a: ['input device', 'input', 'recording device', 'mic device', 'choose mic'], p: 2, at: 'input'},
  {id: 'output', tab: 'voice', sec: '', t: 'Speakers', d: 'Where you hear voices and streams.', a: ['output device', 'audio output', 'playback device', 'sound output', 'choose speakers'], p: 2, at: 'output'},
  {id: 'inputGain', tab: 'voice', sec: '', t: 'Microphone input gain', d: 'How loud your microphone is before anything else. 100% leaves it unchanged.', a: ['mic volume', 'input volume', 'mic boost', 'gain', 'too quiet', 'mic level'], v: 'range', at: 'inputGain'},
  {id: 'micTest', tab: 'voice', sec: '', t: 'Private mic check', d: 'Stops sending your voice, then plays it back only to you. You stay muted when it ends.', a: ['test microphone', 'test privately', 'mic test', 'test mic', 'sound check', 'mic check', 'echo test', 'hear myself'], p: 2, at: 'micTest', row: 'settingsSlotMicTest'},
  {id: 'micLive', tab: 'voice', sec: '', t: 'Hear yourself while talking', d: 'Plays your live microphone back to you. The channel still hears you when your mic is open.', a: ['live monitoring', 'monitor microphone', 'live mic level'], at: 'micLive', row: 'settingsSlotMicTest'},
  {id: 'micMonitor', tab: 'voice', sec: '', t: 'Play it back to me', d: 'During a mic check, play your microphone back to you.', a: ['hear yourself', 'sidetone', 'monitor', 'listen to myself', 'loopback'], v: 'check', at: 'micMonitor'},
  {id: 'mode', tab: 'voice', sec: '', t: 'Transmit', d: 'Voice activity sends when you speak. Push to talk sends only while you hold your key.', o: ['Voice activity', 'Push to talk'], a: ['transmission mode', 'input mode', 'always on'], v: 'choice', at: 'mode'},
  {id: 'mode-ptt', tab: 'voice', sec: 'Transmit', k: 'opt', t: 'Push to talk', d: 'Sends only while you hold your key in Soundstage. For games, set a global key in Keybinds.', a: ['push-to-talk', 'radio'], p: 3, at: 'mode'},
  {id: 'mode-vad', tab: 'voice', sec: 'Transmit', k: 'opt', t: 'Voice activity', d: 'Sends when you speak louder than the threshold.', a: ['auto transmit'], p: 1, at: 'mode'},
  {id: 'pttKey', tab: 'voice', sec: '', t: 'Push-to-talk key', d: 'Works while Soundstage is focused. To talk from other apps and games, set a global key in Keybinds.', a: ['talk key', 'ptt button'], v: 'keys', p: 1, at: 'pttKey', row: 'pttRow'},
  {id: 'micClicks', tab: 'voice', sec: '', t: 'Push-to-talk / Whisper mic clicks', d: 'A short click when your push-to-talk or whisper key opens and closes your microphone. Only you hear it.', a: ['ptt sound', 'ptt beep', 'radio click', 'talk sound', 'preview click'], v: 'check', at: 'micClicks', row: 'micClickRow'},
  {id: 'pttDelay', tab: 'voice', sec: '', t: 'Push-to-talk release delay', d: 'Keeps sending briefly after you let go, so the end of a word is not cut off.', a: ['release delay', 'cut off', 'hangover', 'tail'], v: 'range', at: 'pttDelay'},
  {id: 'threshold', tab: 'voice', sec: '', t: 'Voice activation threshold', d: 'How loud you need to be before voice activity sends.', a: ['sensitivity', 'noise gate', 'gate', 'mic sensitivity', 'keyboard picked up'], v: 'range', at: 'threshold'},
  {id: 'connectMode', tab: 'voice', sec: '', t: 'When I connect', d: 'Browse the server with voice off and pick a channel to join, or join voice right away.', o: ['Browse with voice off', 'Join voice right away'], a: ['browse', 'browse mode', 'browsing', 'lurk', 'voice off', 'auto join voice', 'join voice on connect', 'connect mode', 'join voice automatically'], v: 'choice', p: 2, at: 'connectMode'},
  {id: 'clickJoins', tab: 'voice', sec: '', t: 'Clicking a channel joins voice', d: 'Off: clicking a channel while browsing moves you there with voice still off.', a: ['click to join', 'single click join', 'channel click', 'move without voice', 'click channel'], v: 'check', p: 1, at: 'clickJoins'},
  {id: 'joinMuted', tab: 'voice', sec: '', t: 'Join voice muted', d: 'Start muted whenever you join voice. Off by default.', a: ['start muted', 'mute on join', 'muted on connect', 'auto mute', 'join servers muted'], v: 'check', p: 1, at: 'joinMuted'},
  {id: 'noiseSuppression', tab: 'voice', sec: 'Microphone processing', t: 'Noise suppression', d: 'Removes background noise from your microphone. The AI modes add 19 ms.', o: ['Off', 'Standard', 'AI Fast', 'AI Clean'], a: ['background noise', 'krisp', 'rnnoise', 'keyboard noise', 'fan noise', 'ai noise', 'nvidia broadcast', 'fastenhancer'], v: 'choice', p: 3, at: 'noiseSuppression'},
  {id: 'echoCancellation', tab: 'voice', sec: 'Microphone processing', t: 'Echo cancellation', d: 'Removes sound from your speakers that reaches your microphone.', a: ['echo', 'aec', 'feedback'], v: 'check', at: 'echoCancellation'},
  {id: 'autoGainControl', tab: 'voice', sec: 'Microphone processing', t: 'Automatic gain control', d: 'Keeps your voice at a steady level.', a: ['agc', 'auto gain', 'auto level', 'volume leveling'], v: 'check', at: 'autoGainControl'},
  {id: 'priorityDuck', tab: 'voice', sec: '', t: 'Lower others when a priority speaker talks', d: 'Your volume, not theirs. People you muted stay muted.', a: ['priority ducking', 'priority speaker', 'voice attenuation'], v: 'switch', at: 'priorityDuck'},
  {id: 'priorityDb', tab: 'voice', sec: 'Priority speaker', t: 'Lower by', d: 'How much quieter other voices get, from 0 to 24 dB.', a: ['priority volume', 'priority speaker level', 'ducking amount'], v: 'range', at: 'priorityDb'},
  {id: 'streamDucking', tab: 'voice', sec: '', t: 'Lower stream audio while others talk', d: 'Watched streams get quieter while someone you hear is speaking, and return about 0.4 s after.', a: ['ducking', 'duck', 'attenuation', 'stream volume', 'game audio'], v: 'range', at: 'streamDucking'},

  // ---------------------------------------------------------- Keybinds
  {id: 'p-keybinds', tab: 'keybinds', k: 'page', t: 'Keybinds', d: 'Keys that work while another app or game has focus. Your in-app push-to-talk key stays in Voice and audio.', a: ['hotkey', 'keyboard shortcuts', 'global hotkeys', 'mouse buttons'], p: 2},
  {id: 'hkGlobal', tab: 'keybinds', sec: '', t: 'Global keys', d: 'Push to talk, whisper, mute, deafen, Away, Clip That, Stop all sounds and recording while another app or game has focus. Off until you turn it on.', a: ['global hotkeys', 'system wide', 'keys in game', 'keyboard hook'], v: 'switch', p: 1, at: 'hkGlobal'},
  {id: 'kb-ptt', tab: 'keybinds', sec: 'Talking', t: 'Push to talk', d: 'Hold to talk, even while a game has focus.', a: ['global ptt', 'ptt in games', 'mouse button ptt'], v: 'keys', req: 'hkGlobal', reqt: 'Works once Global keys is on.', p: 2, at: 'hkRow-ptt'},
  {id: 'kb-ptw', tab: 'keybinds', sec: 'Talking', t: 'Push to whisper', d: 'Hold to whisper to your list.', a: ['whisper key', 'ptw'], v: 'keys', req: 'hkGlobal', reqt: 'Works once Global keys is on.', at: 'hkRow-ptw'},
  {id: 'wsSets', tab: 'keybinds', sec: 'Whisper sets', t: 'Whisper sets', d: 'Name a set of people or rooms, or use Radio for commanders and groups. Give each set its own key to hold.', a: ['radio', 'commander', 'group radio', 'whisper set', 'whisper group', 'whisper groups', 'named whisper', 'squad key', 'squad', 'talk to a few people', 'whisper hotkeys', 'command channel'], gate: {connected: true}, p: 1, at: 'wsSets'},
  {id: 'kb-mute', tab: 'keybinds', sec: 'Your voice state', t: 'Toggle mute', d: 'Mutes or unmutes your microphone.', a: ['mute hotkey', 'mute key', 'global mute'], v: 'keys', req: 'hkGlobal', reqt: 'Works once Global keys is on.', at: 'hkRow-mute'},
  {id: 'kb-deafen', tab: 'keybinds', sec: 'Your voice state', t: 'Toggle deafen', d: 'Stops all sound coming in and mutes you.', a: ['deafen hotkey', 'deafen key'], v: 'keys', req: 'hkGlobal', reqt: 'Works once Global keys is on.', at: 'hkRow-deafen'},
  {id: 'kb-away', tab: 'keybinds', sec: 'Your voice state', t: 'Toggle Away', d: 'Sets or clears Away. Auto-Away is in Behavior.', a: ['away hotkey', 'away key'], v: 'keys', req: 'hkGlobal', reqt: 'Works once Global keys is on.', at: 'hkRow-away'},
  {id: 'kb-clip', tab: 'keybinds', sec: 'Clips and sounds', t: 'Clip That', d: 'Saves a clip while Clip That is on.', a: ['clip hotkey', 'clip key', 'save clip key'], v: 'keys', req: 'hkGlobal', reqt: 'Works once Global keys is on.', at: 'hkRow-clip'},
  {id: 'kb-keepoff', tab: 'keybinds', sec: 'Clips and sounds', t: 'Keep the last clip off chat', d: 'During the 5 s wait, keeps a hands-free clip on your PC instead of posting it. Not set by default.', a: ['undo clip', 'cancel post', 'stop posting', 'dont post', 'keep clip'], v: 'keys', req: 'hkGlobal', reqt: 'Works once Global keys is on.', at: 'hkRow-clipKeep'},
  {id: 'kb-aitoggle', tab: 'keybinds', sec: 'AI agents', t: 'Pause/Play my AI agents', d: 'Pauses your AI agents in this channel, or plays them again. Paused agents send nothing. Not set by default.', a: ['pause ai', 'play ai', 'ai hotkey', 'pause agent', 'mute ai', 'stop ai'], v: 'keys', req: 'hkGlobal', reqt: 'Works once Global keys is on.', at: 'hkRow-aiToggle'},
  {id: 'kb-sbstop', tab: 'keybinds', sec: 'Clips and sounds', t: 'Stop all sounds', d: 'Stops every soundboard sound. Works with Sound keys or Global keys on.', a: ['stop soundboard', 'silence soundboard', 'panic key'], v: 'keys', at: 'hkRow-sbStop'},
  {id: 'hkSoundKeys', tab: 'keybinds', sec: 'Sound keys', t: 'Sound keys', d: 'Keys you gave to sounds. They work in other apps and games.', a: ['soundboard keys', 'soundboard hotkeys', 'key per sound', 'deck keys', 'numpad sounds'], v: 'switch', p: 1, at: 'hkSoundKeys'},
  {id: 'kb-rec', tab: 'keybinds', sec: 'Recording', t: 'Start or stop recording', d: 'Starts right away with your choices in Recording, or stops and saves. Not set by default.', a: ['record hotkey', 'record key', 'recording hotkey', 'recording shortcut'], v: 'keys', at: 'hkRow-recToggle'},
  {id: 'kb-recpause', tab: 'keybinds', sec: 'Recording', t: 'Pause or resume recording', d: 'Nothing is saved while paused. Not set by default.', a: ['pause recording', 'pause hotkey', 'resume recording'], v: 'keys', at: 'hkRow-recPause'},
  {id: 'kb-wayland', tab: 'keybinds', sec: 'Wayland', t: 'Wayland desktop shortcuts', d: 'Your desktop confirms each global key once. Keyboard keys only.', a: ['wayland', 'portal', 'gnome shortcuts', 'kde shortcuts', 'desktop shortcuts'], gate: {os: 'wayland'}, land: 'hkGlobal', at: 'hkWayland'},
  {id: 'kb-xwayland', tab: 'keybinds', sec: 'Wayland', t: 'Allow XWayland mouse buttons', d: 'Also listen in X11 and Proton games, so Mouse 3, 4 and 5 work while one of them has focus.', a: ['xwayland', 'proton', 'mouse 4', 'mouse 5'], v: 'switch', gate: {os: 'wayland'}, land: 'hkGlobal', at: 'hkXwayland'},

  // ---------------------------------------------------------- Soundboard
  {id: 'p-soundboard', tab: 'soundboard', k: 'page', t: 'Soundboard', d: 'Short sounds you play into your channel, or just for yourself. They stay on this PC.', a: ['meme sounds', 'airhorn', 'sounds', 'cart wall', 'sound pad'], p: 3},
  {id: 'sbSetAdd', tab: 'soundboard', sec: 'Library', t: 'Add sounds', d: 'Add audio files from your PC. Nothing is uploaded.', a: ['import sounds', 'upload sound', 'new sound'], at: 'sbSetAdd'},
  {id: 'sbSetOpenKey', tab: 'soundboard', sec: 'Deck', t: 'Open the deck over games', d: 'The key that opens your sounds over a game. Press it again to close.', a: ['deck hotkey', 'soundboard over game', 'open soundboard', 'stream deck', 'sound pad key'], v: 'keys', at: 'sbSetOpenKey'},
  {id: 'sbSetClose', tab: 'soundboard', sec: 'Deck', t: 'Close after each sound', d: 'The deck over your game closes once a sound plays.', a: ['auto close deck', 'keep deck open'], v: 'switch', at: 'sbSetClose'},
  {id: 'sbSetKeys', tab: 'soundboard', sec: 'Deck', t: 'Sound keys', d: 'Turns every sound’s own key on or off. To set one, click a sound and press the key.', a: ['soundboard hotkeys', 'sound hotkeys', 'bind sound', 'key per sound', 'hotkey slot'], v: 'switch', at: 'sbSetKeys'},
  {id: 'sb-broadcast', tab: 'soundboard', sec: 'Levels', t: 'Channel hears', d: 'How loud sounds are for everyone in the channel.', a: ['soundboard volume', 'sound volume', 'broadcast volume'], v: 'range', at: 'sbSet-broadcast'},
  {id: 'sb-monitor', tab: 'soundboard', sec: 'Levels', t: 'I hear', d: 'How loud you hear sounds yourself.', a: ['monitor', 'hear soundboard', 'local volume', 'just me'], v: 'range', at: 'sbSet-monitor'},
  {id: 'sbSetAuto', tab: 'soundboard', sec: 'More sound settings', t: 'Even out loudness', d: 'Quiet sounds get louder, loud ones quieter.', a: ['normalize', 'normalise', 'auto level', 'volume leveling', 'lufs'], v: 'switch', at: 'sbSetAuto'},
  {id: 'sb-cooldown', tab: 'soundboard', sec: 'More sound settings', t: 'Wait between sounds', d: 'The shortest gap between two sounds you start.', a: ['spam cooldown', 'spam', 'cooldown', 'rate limit', 'delay between sounds'], v: 'choice', at: 'sbSetCooldown'},
  {id: 'sb-overlap', tab: 'soundboard', sec: 'More sound settings', t: 'Sounds at once', d: 'One more than this stops the oldest.', a: ['overlap', 'simultaneous sounds', 'max sounds'], v: 'choice', at: 'sbSetOverlap'},
  {id: 'sb-stop', tab: 'soundboard', sec: 'More sound settings', t: 'Stop all sounds', d: 'One key that stops every sound. The same key as in Keybinds.', a: ['stop sounds', 'silence', 'panic'], v: 'keys', at: 'sbSetStopKey'},
  {id: 'sbSetReveal', tab: 'soundboard', sec: 'More sound settings', t: 'Show folder', d: 'Opens the folder where your sounds are kept.', a: ['sounds folder', 'file location', 'where are my sounds'], at: 'sbSetReveal'},

  // ---------------------------------------------------------- Clip That
  {id: 'p-clip', tab: 'clip', k: 'page', t: 'Clip That', d: 'Keeps the last minutes of your channel ready in memory, so you can save a moment after it happens.', a: ['replay buffer', 'record last minutes', 'save last', 'medal', 'outplayed'], p: 3},
  {id: 'clipArm', tab: 'clip', sec: '', t: 'Turn on Clip That', d: 'People in your channel see you as recording, in Soundstage and in official TeamSpeak clients.', a: ['enable clips', 'start buffering', 'replay on'], v: 'switch', p: 1, at: 'clipArm'},
  {id: 'clipLen', tab: 'clip', sec: 'Length', t: 'Clip length', d: 'How far back a clip reaches, from 0:15 to 8:00.', a: ['duration', 'how long', '8 minutes', 'buffer length', 'seconds'], v: 'choice', at: 'clipLen'},
  {id: 'clipKeep', tab: 'clip', sec: 'What to keep', t: 'What to keep', d: 'Voice only, or voice and video from your game or the stream you watch.', o: ['Voice only', 'Voice and video'], a: ['video clips', 'record video', 'game video', 'capture game'], v: 'choice', at: 'clipKeepMode'},
  {id: 'clipSource', tab: 'clip', sec: 'What to keep', t: 'Video source', d: 'Your own game, or the stream in the big view.', o: ['My game', 'Stream I watch'], a: ['record game', 'record stream'], v: 'choice', req: 'clipKeep', reqt: 'Shows when What to keep is Voice and video.', at: 'clipSource', row: '='},
  {id: 'clipQuality', tab: 'clip', sec: 'What to keep', t: 'Video quality', d: '720p 30 or 1080p 30. Encoded on your graphics card as H.265 when it can, otherwise AV1 or H.264.', o: ['720p 30', '1080p 30'], a: ['resolution', '1080p', '720p', 'fps', 'quality', 'gpu', 'hevc', 'h265', 'h264', 'av1', 'encoder', 'codec', 'hardware encoding'], v: 'choice', req: 'clipKeep', reqt: 'Shows when What to keep is Voice and video.', p: 1, at: 'clipQuality', row: '='},
  {id: 'clipParty', tab: 'clip', sec: 'What to keep', t: 'Include party chat', d: 'Clips with video also keep everyone you hear and your own microphone.', a: ['teammates', 'friends voices', 'include voices', 'my voice in clips'], v: 'switch', req: 'clipKeep', reqt: 'Shows when What to keep is Voice and video. Voice only clips always keep party chat.', p: 2, at: 'clipParty'},
  {id: 'clipMem', tab: 'clip', sec: 'Memory', t: 'Memory limit', d: 'The most memory Clip That may use. It never writes to your disk while it is on.', a: ['ram', 'ram limit', 'memory use'], v: 'choice', at: 'clipMemLimit', row: 'clipMem'},
  {id: 'clipHotkey', tab: 'clip', sec: 'Hotkey', t: 'Hotkey', d: 'Your Clip That key. Change opens Keybinds, where keys work while a game has focus.', a: ['clip key', 'save clip shortcut'], v: 'keys', at: 'clipHotkey'},
  {id: 'clipFolder', tab: 'clip', sec: 'Save clips to', t: 'Save clips to', d: 'Where saved clips go on this PC.', a: ['folder', 'save location', 'output folder', 'clips folder', 'directory', 'path'], at: 'clipFolder'},
  {id: 'clipPost', tab: 'clip', sec: 'Post clips to channel chat', t: 'Post clips to channel chat', d: 'Automatically, Ask each time or Never, for clips under your size limit.', o: ['Automatically', 'Ask each time', 'Never'], a: ['auto share', 'share clips', 'send to chat', 'upload clips', 'auto post'], v: 'choice', at: 'clipPost', row: '='},
  {id: 'clipPostLimit', tab: 'clip', sec: 'Post clips to channel chat', t: 'Posting limit', d: 'Clips over this size stay on your PC.', a: ['max size', 'file size', '10 mb', '25 mb'], v: 'choice', at: 'clipPostLimit'},
  {id: 'clipServerNever', tab: 'clip', sec: 'Post clips to channel chat', t: 'Never post clips on this server', d: 'Clips you save on this server stay on your PC.', a: ['dont post here', 'no auto post'], v: 'check', gate: {connected: true}, at: 'clipServerNever'},
  {id: 'clipVoice', tab: 'clip', sec: 'Hands-free', t: 'Say “clip that” to save', d: 'Soundstage listens only for those two words, on this PC, while Clip That is on.', a: ['voice command', 'hands free', 'voice trigger', 'wake word', 'speech', 'steelseries', 'clip that voice'], v: 'switch', p: 2, at: 'clipVoice'},
  {id: 'clipWhose', tab: 'clip', sec: 'Hands-free', t: 'Whose voice', d: 'Only my voice, or anyone in the channel.', o: ['Only my voice', 'Anyone in the channel'], a: ['others say clip that', 'friends trigger'], v: 'choice', req: 'clipVoice', reqt: 'Shows when Say “clip that” to save is on.', at: 'clipWho'},
  {id: 'clipSens', tab: 'clip', sec: 'Hands-free', t: 'Sensitivity', d: 'Higher catches more, and now and then “click that” too.', o: ['Low', 'Medium', 'High'], a: ['trigger sensitivity', 'false triggers', 'accidental saves'], v: 'choice', req: 'clipVoice', reqt: 'Shows when Say “clip that” to save is on.', at: 'clipSens', row: '='},
  {id: 'clipVoiceTest', tab: 'clip', sec: 'Hands-free', t: 'Test it', d: 'Try saying “clip that”. Nothing is saved or posted.', a: ['test voice trigger', 'test phrase', 'test clip that'], req: 'clipVoice', reqt: 'Shows when Say “clip that” to save is on.', at: 'clipTest', row: '='},
  {id: 'clipMoments', tab: 'clip', sec: 'Hands-free', t: 'Mark big moments', d: 'When you laugh or shout, Clip That marks the moment and keeps 0:30 of it in memory.', a: ['auto clip', 'loud moments', 'laugh', 'shout', 'auto highlights', 'moments', 'mark moments'], v: 'switch', p: 1, at: 'clipMoments'},

  // ---------------------------------------------------------- Recording
  {id: 'p-recording', tab: 'recording', k: 'page', t: 'Recording', d: 'Where recordings go, one file or a track per person, and the keys.', a: ['recorder', 'recording settings', 'podcast']},
  {id: 'recFolder', tab: 'recording', sec: 'Save recordings to', t: 'Recording folder', d: 'Where recordings go on this PC.', a: ['save recordings to', 'recordings folder', 'recording location', 'output folder', 'directory', 'path'], at: 'recFolder'},
  {id: 'recWhat', tab: 'recording', sec: 'What to record', t: 'Record tracks', d: 'One file, or the mix plus a file for you and each person heard, all lined up.', o: ['One file', 'Mix + a track per person'], a: ['multitrack', 'multi track', 'separate tracks', 'track per person', 'per speaker', 'audacity', 'reaper', 'stems'], v: 'choice', at: 'recWhat'},
  {id: 'recAsk', tab: 'recording', sec: 'What to record', t: 'Ask before each recording', d: 'Off: REC and the Record key start right away with your choice.', a: ['start recording immediately', 'confirm recording', 'skip question'], v: 'switch', at: 'recAsk'},
  {id: 'recKeys', tab: 'recording', sec: 'Keys', t: 'Recording keys', d: 'Start or stop, and pause or resume. Change opens Keybinds.', a: ['recording shortcuts'], at: 'recKeys'},

  // ---------------------------------------------------------- AI agents
  {id: 'p-agents', tab: 'agents', k: 'page', t: 'AI agents', d: 'Bring your own key. Agents join as visible participants, and the channel is told who hears them.', a: ['ai', 'bots', 'assistant', 'chatgpt', 'openai', 'grok', 'xai', 'claude', 'anthropic', 'elevenlabs', 'gemini', 'google', 'openrouter', 'spicyapi', 'spicy api', 'spicy', 'ollama', 'llm', 'local assistant'], p: 2},
  {id: 'aiNewAgent', tab: 'agents', sec: '', t: 'New agent', d: 'Add an agent with your own key from OpenAI, Google Gemini, xAI, ElevenLabs, Anthropic, SpicyAPI, OpenRouter or a local server.', a: ['create agent', 'add bot', 'add ai'], at: 'aiNewAgent', row: '='},
  {id: 'aiKeys', tab: 'agents', sec: 'API keys', t: 'API keys', d: 'Add, test or remove the keys your agents use. Keys stay encrypted on this PC and are never shown.', a: ['credentials', 'openai key', 'provider key', 'gemini key', 'azure key', 'spicyapi key', 'spicy api key', 'spicy key', 'wss address'], p: 3, at: 'aiKeyProvider', row: 'aiKeys', open: 'aiKeysOpen'},
  {id: 'ag-preset', tab: 'agents', sec: 'Voice engine', k: 'agent', t: 'Voice provider', d: 'OpenAI, Google Gemini Live, xAI Grok Voice, ElevenLabs Realtime, SpicyAPI Live, OpenRouter Realtime, Azure OpenAI, your own realtime address, or Pipeline, with what an hour costs.', o: ['OpenAI', 'Google Gemini Live', 'xAI Grok Voice', 'ElevenLabs Realtime', 'SpicyAPI Live', 'OpenRouter Realtime', 'Azure OpenAI', 'Custom realtime', 'Pipeline'], a: ['gemini live', 'openrouter', 'azure openai', 'spicy live', 'spicyapi live', 'companion call', 'realtime provider', 'hourly cost', 'cost per hour'], at: 'aiVoicePreset', row: '='},
  {id: 'ag-model', tab: 'agents', sec: 'Voice engine', k: 'agent', t: 'Voice model', d: 'The live list of voice models on your key, newest first, with models that are retiring. Refresh it, or use a custom model ID.', a: ['latest model', 'new model', 'gpt realtime', 'gpt live', 'model list', 'refresh models', 'custom model id', 'retiring model'], at: 'aiVoiceModel'},
  {id: 'ag-mode', tab: 'agents', sec: 'Each agent', k: 'agent', t: 'Mode and engine', d: 'Text, voice or both, and whether voice runs realtime or as a pipeline.', o: ['Text', 'Voice', 'Voice + Text', 'Realtime', 'Pipeline'], a: ['realtime', 'pipeline', 'text only'], at: 'aiModeField'},
  {id: 'ag-instructions', tab: 'agents', sec: 'Each agent', k: 'agent', t: 'Instructions', d: 'What the agent knows and how it acts.', a: ['prompt', 'system prompt', 'personality', 'persona'], at: 'aiInstructions'},
  {id: 'ag-provider', tab: 'agents', sec: 'Each agent', k: 'agent', t: 'Provider and model', d: 'Which service answers, and which model it uses.', a: ['model', 'gpt', 'engine'], at: 'aiEngineField'},
  {id: 'ag-voice', tab: 'agents', sec: 'Each agent', k: 'agent', t: 'Voice', d: 'The voice the agent speaks with in your channel.', a: ['tts', 'speech voice', 'text to speech', 'bella bright', 'spicy voice'], at: 'aiVoiceVoice'},
  {id: 'ag-reply', tab: 'agents', sec: 'Each agent', k: 'agent', t: 'Answers', o: ['No limit', 'Short in groups', 'Always short'], d: 'How long its answers are. No limit by default.', a: ['answer length', 'reply length', 'verbose', 'verbosity', 'speech length', 'short answers'], at: 'aiReplyLength', row: '='},
  {id: 'ag-listens', tab: 'agents', sec: 'Each agent', k: 'agent', t: 'Who it listens to', d: 'Only you, everyone here or chosen people. It answers to its name or an @mention.', o: ['Only me', 'Everyone here', 'Chosen people'], a: ['wake word', 'trigger', 'mention', 'push to ask'], at: 'aiAudience', row: '='},
  {id: 'ag-switch', tab: 'agents', sec: 'Each agent', k: 'agent', t: 'When you switch channels', o: ['Follow me', 'Stay', 'Leave'], d: 'Whether the agent follows you, stays or leaves.', a: ['follow me', 'stay in channel'], at: 'aiSwitchField'},
  {id: 'ag-group', tab: 'agents', sec: 'In group chat', k: 'agent', t: 'When someone talks over it', d: 'Finish its answer: only its name and stop, or a click, cuts it off in a group. Or stop when anyone talks.', o: ['Finish its answer', 'Stop when anyone talks'], a: ['group chat', 'barge in', 'interrupt', 'talk over', 'name stop', 'floor'], at: 'aiBargeIn', row: '='},
  {id: 'ag-gate', tab: 'agents', sec: 'In group chat', k: 'agent', t: 'Who hears its name', d: 'The provider hears its name (default), or your PC hears it first and sends nothing until someone says it.', o: ['The provider hears its name', 'Your PC hears its name first'], a: ['wake gate', 'hybrid', 'local ears', 'budget mode', 'provider native'], at: 'aiGroupGate', row: '='},
  {id: 'ag-followup', tab: 'agents', sec: 'In group chat', k: 'agent', t: 'Follow-up without the name', d: 'After an answer, the person who asked can keep talking for a few seconds. Off, 2, 4 (default), 6 or 8 seconds.', o: ['Off', '2 s', '4 s', '6 s', '8 s'], a: ['follow up', 'follow-up window', 'no wake word', 'conversation window'], at: 'aiFollowUp', row: '='},
  {id: 'ag-adaptive', tab: 'agents', sec: 'In group chat', k: 'agent', t: "Talk normally when it's just you", d: 'Alone with you, no name needed and you can interrupt it.', a: ['one on one', 'adaptive', 'alone', 'solo'], v: 'switch', at: 'aiAdaptive'},
  {id: 'ag-listento', tab: 'agents', sec: 'Cost', k: 'agent', t: 'Listens to', d: 'Its name, Push-to-Ask, or Hands-free. Its name sends nothing until someone says it.', o: ['Its name', 'Push-to-Ask', 'Hands-free'], a: ['open mic', 'everything', 'auto listen', 'hands free', 'cheapest', 'wake word cost'], at: 'aiListensTo', row: '='},
  {id: 'ag-empty', tab: 'agents', sec: 'Cost', k: 'agent', t: 'Stop and leave when nobody is listening', d: 'Nobody else in voice, or everyone left is away or deafened: it closes its connection and leaves at once. Bots and AIs do not count.', a: ['empty channel', 'nobody listening', 'auto leave', 'leave when empty', 'everyone left'], v: 'switch', at: 'aiLeaveEmpty'},
  {id: 'ag-budget', tab: 'agents', sec: 'Cost', k: 'agent', t: 'Daily limit', d: 'It pauses when today\'s spend reaches it. Spend is an estimate from list prices; your provider bills the real amount.', a: ['spending', 'cost', 'money', 'budget', 'daily budget', 'price', 'dollars'], at: 'aiLimdailyUSD'},
  {id: 'ag-session', tab: 'agents', sec: 'Limits', k: 'agent', t: 'Session budget', d: 'The most one session may spend, as estimated.', a: ['session budget', 'session cost'], at: 'aiLimsessionUSD'},
  {id: 'ag-monthly', tab: 'agents', sec: 'Limits', t: 'Monthly cap, all agents', d: 'The most all your agents may spend in a month, as estimated.', a: ['spending limit', 'monthly budget', 'cost cap'], land: 'p-agents', at: 'aiMonthly'},
  {id: 'ag-rate', tab: 'agents', sec: 'Limits', k: 'agent', t: 'Most replies a minute', d: 'Stops an agent from answering too often.', a: ['rate limit', 'spam'], at: 'aiLimrepliesPerMin'},
  {id: 'ag-idle', tab: 'agents', sec: 'Cost', k: 'agent', t: 'Leave when nobody asks for', d: 'Off unless you set minutes: the agent leaves after that long without being asked.', a: ['timeout', 'quiet minutes', 'leaves when idle'], at: 'aiLimidleMinutes'},
  {id: 'ag-sessionmin', tab: 'agents', sec: 'Limits', k: 'agent', t: 'Voice session limit', d: 'Off unless you set it: the longest one voice session may run, in minutes.', a: ['voice time limit', 'max session'], at: 'aiLimsessionMinutes'},
  {id: 'ag-level', tab: 'agents', sec: 'TeamSpeak identity', k: 'agent', t: 'Upgrade to level', d: 'Each agent joins with its own TeamSpeak identity. Some servers need a higher security level.', a: ['security level', 'identity level'], at: 'aiUpgradeTo'},

  // ---------------------------------------------------------- Streamer Mode
  {id: 'p-streamer', tab: 'streamer', k: 'page', t: 'Streamer Mode', d: 'Hides addresses, passwords, keys and private messages while you stream or share your screen.', a: ['obs', 'privacy', 'safe mode', 'twitch', 'youtube', 'censor', 'hide stuff on stream'], p: 3},
  {id: 'smMaster', tab: 'streamer', sec: '', t: 'Turn on Streamer Mode', d: 'Ctrl Alt S turns it on or off from anywhere in Soundstage.', a: ['streamer toggle', 'safe'], v: 'switch', p: 1, at: 'smMaster'},
  {id: 'sm-auto', tab: 'streamer', sec: 'Turn on', t: 'When I share a whole screen', d: 'Turns on while you share a whole screen and off when the share ends.', a: ['automatic', 'auto streamer mode'], v: 'switch', at: 'smAutoScreen'},
  {id: 'sm-capture', tab: 'streamer', sec: 'Turn on', t: 'Hide Soundstage windows from capture', d: 'Soundstage windows turn black in screen captures and recordings.', a: ['capture exclusion', 'black window', 'hide from obs', 'content protection'], v: 'switch', gate: {os: 'windows'}, at: 'smProtect'},
  {id: 'sm-addr', tab: 'streamer', sec: 'Hide', t: 'Server addresses, IDs and IPs', d: 'Dots instead of addresses, unique IDs and IPs.', a: ['ip', 'address', 'uid', 'hide ip'], v: 'check', at: 'smHide0'},
  {id: 'sm-invite', tab: 'streamer', sec: 'Hide', t: 'Invites and passwords', d: 'Invite links and passwords never show while it is on.', a: ['invite link', 'hide password'], v: 'check', at: 'smHide1'},
  {id: 'sm-dm', tab: 'streamer', sec: 'Hide', t: 'Direct message text', d: 'Hidden until you click to reveal it for 10 s.', a: ['hide dms', 'private messages', 'dm'], v: 'check', at: 'smHide2'},
  {id: 'sm-keys', tab: 'streamer', sec: 'Hide', t: 'AI agent keys and server banners', d: 'Key endings and server banner images stay hidden.', a: ['hide keys', 'banners'], v: 'check', at: 'smHide3'},
  {id: 'sm-overlay', tab: 'streamer', sec: 'Hide', t: 'Game overlay', d: 'Names and message text are hidden in overlay toasts while Streamer Mode is on.', a: ['overlay privacy', 'hide overlay messages'], at: 'smOverlay'},
  {id: 'sm-chimes', tab: 'streamer', sec: 'Hide', t: 'Notification sounds', d: 'Mutes notification sounds while Streamer Mode is on.', a: ['mute chimes on stream'], v: 'check', at: 'smHide4'},

  // ---------------------------------------------------------- Appearance
  {id: 'p-appearance', tab: 'appearance', k: 'page', t: 'Appearance', d: 'Theme, density and text size. Changes show right away and stay on this PC.', a: ['look', 'display', 'colors', 'colours', 'ui']},
  {id: 'apTheme', tab: 'appearance', sec: '', t: 'Theme', d: 'Dark, Onyx (true black) or Ash (light).', o: ['Dark', 'Onyx', 'Ash'], v: 'choice', p: 2, at: 'apTheme'},
  {id: 'apTheme-dark', tab: 'appearance', sec: 'Theme', k: 'opt', t: 'Dark', d: 'Broadcast navy. The default.', a: ['dark mode', 'default theme'], p: 2, at: 'apTheme-dark'},
  {id: 'apTheme-onyx', tab: 'appearance', sec: 'Theme', k: 'opt', t: 'Onyx', d: 'True black, for OLED screens.', a: ['oled', 'amoled', 'black', 'pure black', 'true black', 'dark mode'], p: 1, at: 'apTheme-onyx'},
  {id: 'apTheme-ash', tab: 'appearance', sec: 'Theme', k: 'opt', t: 'Ash', d: 'Light, for bright rooms.', a: ['light mode', 'white', 'bright'], p: 3, at: 'apTheme-ash'},
  {id: 'apDensity', tab: 'appearance', sec: '', t: 'Density', d: 'Message and channel list spacing.', o: ['Compact', 'Default', 'Spacious'], a: ['spacing', 'compact mode', 'cozy', 'padding'], v: 'choice', at: 'apDensity'},
  {id: 'apFont', tab: 'appearance', sec: '', t: 'Chat font size', d: 'Messages, message box, channel names.', a: ['text size', 'font size', 'zoom', 'bigger text', 'smaller text', 'scale'], v: 'choice', at: 'apFont'},
  {id: 'apTime', tab: 'appearance', sec: '', t: 'Timestamps', d: '12-hour or 24-hour time.', o: ['12-hour', '24-hour'], a: ['clock', 'time format', '24 hour', 'am pm', 'military time'], v: 'choice', at: 'apTime'},
  {id: 'apWidth', tab: 'appearance', sec: '', t: 'Channel list width', d: 'Or drag its edge. Double-click resets.', a: ['sidebar width', 'channel sidebar', 'resize sidebar'], v: 'range', at: 'apWidth'},

  // ---------------------------------------------------------- Behavior
  {id: 'p-behavior', tab: 'behavior', k: 'page', t: 'Behavior', d: 'What Soundstage does when you sign in, when it opens, how it updates, when you close it and when you step away.', a: ['behaviour', 'launch', 'close']},
  {id: 'bhStartup', tab: 'behavior', sec: 'When you sign in to Windows', secl: 'When you log in', t: 'Start Soundstage when you sign in', tl: 'Start Soundstage when you log in', d: 'Open by default when installed. Stay closed, open, or open in the background.', o: ['Stay closed', 'Open', 'Open in the background'], a: ['start with windows', 'open on startup', 'start automatically', 'startup apps', 'login items'], v: 'choice', gate: {install: true}, p: 3, at: 'bhStartup'},
  {id: 'bhStartup-bg', tab: 'behavior', sec: 'When you sign in to Windows', secl: 'When you log in', k: 'opt', t: 'Open in the background', d: 'No window. Waits in the tray, ready for calls.', a: ['start minimized', 'silent start', 'hidden', 'start in tray'], gate: {install: true}, p: 1, at: 'bhStartup-bg'},
  {id: 'updateAuto', tab: 'behavior', sec: 'Updates', t: 'Updates', d: 'Automatic by default: downloads in the background and installs when Soundstage starts, never during a call.', o: ['Automatic', 'Download, then ask', 'Manual'], a: ['auto update', 'update automatically', 'automatic updates', 'latest version', 'release', 'version check'], v: 'choice', p: 3, at: 'updateAuto'},
  {id: 'updateAuto-ask', tab: 'behavior', sec: 'Updates', k: 'opt', t: 'Download, then ask', d: 'Downloads in the background. You choose when to restart and install.', a: ['download and ask', 'ask before updating', 'ask to install', 'notify about updates'], p: 1, at: 'updateAuto-ask'},
  {id: 'updateAuto-manual', tab: 'behavior', sec: 'Updates', k: 'opt', t: 'Manual', d: 'Never checks or downloads by itself.', a: ['manual updates', 'turn off updates', 'disable updates', 'stop updating', 'no automatic updates'], p: 1, at: 'updateAuto-manual'},
  {id: 'bhCheckNow', tab: 'behavior', sec: 'Updates', t: 'Check for updates', d: 'Looks for a new version now. Shows the version you have.', a: ['check now', 'check updates', 'update now', 'install update', 'version', 'about'], p: 3, at: 'bhCheckNow'},
  {id: 'bhWhatsNew', tab: 'behavior', sec: 'Updates', t: 'What’s new', d: 'The highlights of this version and the ones before it.', a: ['whats new', 'changelog', 'release notes', 'new features', 'changes'], p: 1, at: 'bhWhatsNew'},
  {id: 'bhClose', tab: 'behavior', sec: 'When you close the window', t: 'When you close the window', d: 'Quit Soundstage, or keep running in the tray.', o: ['Quit Soundstage', 'Keep running in the tray'], a: ['close button', 'x button', 'exit', 'closing'], v: 'choice', p: 1, at: 'bhClose'},
  {id: 'bhClose-tray', tab: 'behavior', sec: 'When you close the window', k: 'opt', t: 'Keep running in the tray', d: 'You stay in your call. Open it again from the tray icon.', a: ['minimize to tray', 'close to tray', 'run in background', 'stay connected when closed'], p: 3, at: 'bhClose-tray'},
  {id: 'bhClose-quit', tab: 'behavior', sec: 'When you close the window', k: 'opt', t: 'Quit Soundstage', d: 'Leaves your call and closes completely.', a: ['exit on close', 'close completely'], at: 'bhClose-quit'},
  {id: 'dkTray', tab: 'behavior', sec: 'When you close the window', t: 'Show Soundstage in the system tray', d: 'Mute, deafen, set Away or quit from the icon by the clock.', a: ['tray icon', 'indicator', 'appindicator'], v: 'switch', p: 2, at: 'dkTray'},
  {id: 'bhAskQuit', tab: 'behavior', sec: 'When you close the window', t: 'Ask before quitting during a call', d: 'Only while you’re in voice, sharing, recording or Clip That is holding a replay.', a: ['quit confirmation', 'confirm exit', 'are you sure', 'accidental close'], v: 'switch', at: 'bhAskQuit'},
  {id: 'awayAfter', tab: 'behavior', sec: 'When you step away', t: 'Set me Away after', d: 'Sets your TeamSpeak status to Away and clears it when you’re back.', o: ['Off', '5 min', '10 min', '15 min', '30 min'], a: ['auto away', 'autoaway', 'away timer'], v: 'choice', p: 3, at: 'awayAfter'},
  {id: 'awayOnLock', tab: 'behavior', sec: 'When you step away', t: 'Set me Away when my screen locks', d: 'Works whenever your desktop reports a locked session.', a: ['lock screen', 'screen lock'], v: 'switch', at: 'awayOnLock'},
  {id: 'awayMute', tab: 'behavior', sec: 'When you step away', t: 'Also mute my microphone', d: 'It stays muted when you’re back. Unmute when you’re ready.', a: ['mute when away'], v: 'switch', req: 'awayAny', reqt: 'Turn on one of the Away options above first.', at: 'awayMute'},
  {id: 'bhProtocol', tab: 'behavior', sec: 'When you open a TeamSpeak link', t: 'Open ts3server:// links with Soundstage', d: 'Links from browsers and chats open here. Soundstage always asks before joining.', a: ['teamspeak links', 'protocol handler', 'default app', 'invite links', 'url handler'], v: 'switch', at: 'protocolSwitch'},

  // ---------------------------------------------------------- Notifications and chat
  {id: 'p-chat', tab: 'chat', k: 'page', t: 'Notifications and chat', d: 'What makes a sound and what links do.', a: ['chat settings', 'sounds']},
  {id: 'chimes', tab: 'chat', sec: 'Notifications and links', t: 'Notification sounds', d: 'Messages, mentions, people joining or leaving your channel. Silent while deafened.', a: ['chime', 'ping', 'message sound', 'join sound'], v: 'check', p: 2, at: 'chimes'},
  {id: 'quietMode', tab: 'chat', sec: 'Notifications and links', t: 'Quiet mode', d: 'Holds back notification sounds, message alerts, overlay chat toasts and desktop notifications. Messages still arrive.', a: ['silence', 'mute notifications'], v: 'check', p: 2, at: 'quietMode'},
  {id: 'muteSounds', tab: 'chat', sec: 'Notifications and links', t: 'Mute & deafen sounds', d: 'Soft tones when you mute, unmute, deafen or undeafen.', a: ['feedback tones', 'beep on mute'], v: 'check', at: 'muteSounds'},
  {id: 'ntToasts', tab: 'chat', sec: 'Message alerts', t: 'Alerts in Soundstage', d: 'A short alert for direct messages, mentions and server broadcasts while you look at something else here.', a: ['in app alerts', 'message toast', 'dm alert', 'popup'], v: 'check', at: 'ntToasts'},
  {id: 'ntNative', tab: 'chat', sec: 'Message alerts', t: 'Desktop notifications', d: 'From your system while Soundstage isn’t in front.', a: ['windows notifications', 'native notifications', 'system notifications', 'push notifications', 'notify me'], v: 'check', p: 1, at: 'ntNative'},
  {id: 'ntHide', tab: 'chat', sec: 'Message alerts', t: 'Hide names and text in desktop notifications', d: 'They say only “New message”. Always so in Streamer Mode, while you share your screen and while it is locked.', a: ['notification privacy', 'notification preview', 'lock screen', 'hide sender'], v: 'check', req: 'ntNative', reqt: 'Works once Desktop notifications is on.', at: 'ntHide'},
  {id: 'links', tab: 'chat', sec: 'Notifications and links', t: 'Clickable web links', d: 'Always asks before opening your browser. No previews.', a: ['urls', 'hyperlinks', 'link previews', 'open links'], v: 'check', at: 'links'},
  {id: 'notifyVolume', tab: 'chat', sec: '', t: 'Notification volume', d: 'How loud notification sounds play.', a: ['chime volume', 'alert volume'], v: 'range', at: 'notifyVolume'},
  {id: 'soundTheme', tab: 'chat', sec: 'Sound Pack & Custom Sounds', t: 'Sound theme', d: 'Soundstage, Classic or Minimal.', o: ['Soundstage', 'Classic', 'Minimal'], a: ['sound pack', 'notification theme', 'sound style'], v: 'choice', at: 'soundThemeLabel'},
  {id: 'customSounds', tab: 'chat', sec: 'Sound Pack & Custom Sounds', t: 'Custom sounds', d: 'A short WAV, OGG or MP3 (up to 512 KB and 5 s) for any notification.', a: ['custom notification', 'own sound', 'replace sound', 'ping sound'], at: 'soundPack'},
  {id: 'joinAnnounce', tab: 'chat', sec: 'Sound Pack & Custom Sounds', t: 'Join announcement', d: 'Says “Someone has joined the voice channel” when someone joins your channel, or plays your own clip. Off by default.', a: ['announce joins', 'voice announcement', 'someone joined', 'join voice', 'tts join', 'join clip'], v: 'check', at: 'joinAnnounce'},

  // ---------------------------------------------------------- Overlay
  {id: 'p-overlay', tab: 'overlay', k: 'page', t: 'Overlay', d: 'Who is talking, on top of games and apps while you are connected.', a: ['game overlay', 'discord overlay', 'who is talking'], p: 2},
  {id: 'ovEnabled', tab: 'overlay', sec: '', t: 'Show overlay', d: 'Who is talking, on top of games and apps while connected. Clicks pass through it.', a: ['enable overlay'], v: 'check', p: 1, at: 'ovEnabled'},
  {id: 'ovMode', tab: 'overlay', sec: '', t: 'Overlay mode', d: 'Speaking only, or all voice members.', o: ['Speaking only', 'All voice members'], v: 'choice', at: 'ovMode'},
  {id: 'ovPosition', tab: 'overlay', sec: '', t: 'Position', d: 'Which corner of the screen.', o: ['Top-Left', 'Top-Right', 'Bottom-Left', 'Bottom-Right', 'Custom'], a: ['corner', 'overlay location'], v: 'choice', at: 'ovPosition'},
  {id: 'ovDisplay', tab: 'overlay', sec: '', t: 'Display', d: 'Which monitor the overlay shows on.', a: ['monitor', 'screen', 'second monitor'], at: 'ovDisplay'},
  {id: 'ovOpacity', tab: 'overlay', sec: '', t: 'Opacity', d: 'How see-through the overlay is.', a: ['transparency', 'transparent', 'see through'], v: 'range', at: 'ovOpacity'},
  {id: 'ovEdit', tab: 'overlay', sec: '', t: 'Unlock & drag position', d: 'Move the overlay by dragging it on screen.', a: ['move overlay', 'drag overlay', 'reposition'], at: 'ovEdit'},
  {id: 'ovCompact', tab: 'overlay', sec: '', t: 'Compact', d: 'A smaller overlay.', a: ['small overlay', 'mini'], v: 'check', at: 'ovCompact'},
  {id: 'ovToasts', tab: 'overlay', sec: '', t: 'Chat toasts', d: 'New channel messages and DMs for 4 s.', a: ['message popups', 'notifications in game'], v: 'check', at: 'ovToasts'},
  {id: 'ovHideText', tab: 'overlay', sec: '', t: 'Hide message text', d: 'Toasts show only who wrote.', a: ['hide messages in game'], v: 'check', at: 'ovHideText'},
  {id: 'ovSelf', tab: 'overlay', sec: '', t: 'Show my muted or deafened status', d: 'Shows on the overlay when you are muted or deafened.', a: ['my status'], v: 'check', at: 'ovSelf'},
  {id: 'ovHotkey', tab: 'overlay', sec: '', t: 'Lock / unlock hotkey', d: 'Toggles dragging the overlay.', a: ['overlay key', 'overlay shortcut'], v: 'keys', at: 'ovHotkey'},

  // ---------------------------------------------------------- Account
  {id: 'p-account', tab: 'account', k: 'page', t: 'Account', d: 'Your TeamSpeak identity, how servers see you, and the server images kept on this PC.', a: ['profile', 'me', 'user']},
  {id: 'identity', tab: 'account', sec: '', t: 'TeamSpeak identity', d: 'How servers recognise you. View, export or replace it.', a: ['uid', 'unique id', 'backup identity', 'multiple identities', 'identities', 'new identity', 'security level'], p: 2, at: 'identitySettings'},
  {id: 'idImportTs', tab: 'account', sec: 'TeamSpeak identity', t: 'Import from TeamSpeak', d: 'Use an identity from the official TeamSpeak client on this PC. In Identities, choose From TeamSpeak.', a: ['import teamspeak', 'teamspeak identity', 'ts6 identity', 'ts3 identity', 'official client', 'import identity', 'from teamspeak', 'migrate', 'import ini'], p: 2, at: 'identitySettings', note: ' is in Identities. Press Enter to open it.'},
  {id: 'idExportIni', tab: 'account', sec: 'TeamSpeak identity', t: 'Export for TeamSpeak (.ini)', d: 'Save an identity file the official TeamSpeak client can import. In Identities, select one, then Export for TeamSpeak.', a: ['export identity', 'export ini', 'identity file', 'export to teamspeak', 'backup identity'], p: 1, at: 'identitySettings', note: ' is in Identities. Press Enter to open it.'},
  {id: 'avatar', tab: 'account', sec: '', t: 'Avatar', d: 'Shown to everyone on the server you are connected to. PNG, JPEG, WebP or GIF, up to 512 KB.', a: ['image'], gate: {connected: true}, at: 'avatarUpload'},
  {id: 'phonetic', tab: 'account', sec: 'Your profile on this server', t: 'How to say your name', d: 'Phonetic nickname. Everyone on the server sees it next to your name.', a: ['pronunciation', 'phonetic nickname', 'pronounce'], gate: {connected: true}, at: 'profilePhonetic'},
  {id: 'profileDesc', tab: 'account', sec: 'Your profile on this server', t: 'Description', d: 'A few words about you that people on the server can read.', a: ['bio', 'about me'], gate: {connected: true}, at: 'profileDescription'},
  {id: 'banners', tab: 'account', sec: 'Server banners and icons', t: 'Server banners', d: 'Banners load only after you choose Load once or Always for a server.', a: ['banner', 'forget banners', 'server image'], at: 'brandForget'},
  {id: 'iconCache', tab: 'account', sec: 'Server banners and icons', t: 'Server icons', d: 'Custom icons are kept per server on this PC. Clear the cache here.', a: ['icon cache', 'clear cache', 'icons'], at: 'iconCacheClear'},

  // ---------------------------------------------------------- Not in Settings (never jumps)
  {id: 'x-share', tab: 'elsewhere', k: 'info', t: 'Screen share quality', d: 'Resolution, frame rate and bitrate are chosen each time you share, in the Share dialog.', a: ['stream quality', '4k', '1440p', '60 fps', 'bitrate', 'go live', 'screen share', 'streaming quality']},
  {id: 'x-uservol', tab: 'elsewhere', k: 'info', t: 'Volume for one person', d: 'Right-click someone and drag User volume, or choose Mute for me.', a: ['user volume', 'person volume', 'mute someone', 'block', 'local mute', 'individual volume', 'friend volume']},
  {id: 'x-servers', tab: 'elsewhere', k: 'info', t: 'Saved servers', d: 'Soundstage never connects by itself. Your servers are on the left: click one to join. Right-click a server to edit it, remove its saved password or forget it.', a: ['auto connect', 'autoconnect', 'auto join', 'join on startup', 'connect on startup', 'default server', 'saved servers', 'add server', 'bookmarks']},
  {id: 'x-pins', tab: 'elsewhere', k: 'info', t: 'Pins', d: 'Pin a message or a link for a channel or the whole server, with an emoji, symbol or image button: the pin at the top right of the chat. Pins live in the channel’s Files; people with file upload permission there can change them.', a: ['pin', 'pinned', 'pinned messages', 'pin message', 'pin link', 'server pins', 'channel pins', 'bookmarks', 'quick links', 'emoji buttons', 'icon', 'favorites']},
  {id: 'x-server', tab: 'elsewhere', k: 'info', t: 'Server settings, bans and groups', d: 'Click the server name at the top left, then Server tools: server info, groups, bans, privilege keys and invite passwords. Kick and ban someone from their menu, under Moderate.', a: ['admin', 'ban', 'kick', 'permissions', 'privilege key', 'welcome message', 'server name', 'server info', 'server icon', 'group icons', 'complaints']},
  {id: 'x-invite', tab: 'elsewhere', k: 'info', t: 'Invite people', d: 'Click the server name at the top left, then Invite people. For one channel, right-click it and choose Invite to this channel.', a: ['invite', 'invite link', 'invite friends', 'share server', 'temporary invite']},
  {id: 'x-channels', tab: 'elsewhere', k: 'info', t: 'Create, edit or delete a channel', d: 'Right-click a channel (or Shift+F10): Room info shows its limits. Use Move up or Move down to reorder it. Create, edit, icon, limits and Delete are under Manage channel.', a: ['create channel', 'new channel', 'delete channel', 'edit channel', 'channel settings', 'sub-channel', 'manage channel', 'default channel', 'reorder rooms', 'room facts']},
  {id: 'x-roster', tab: 'elsewhere', k: 'info', t: 'Who’s shown in voice channels', d: 'The ⋯ beside Voice Channels shows everyone or only your room and rooms you follow. Right-click a room to Follow it for join and leave alerts, or hide its people.', a: ['follow room', 'follow channel', 'roster', 'subscriptions', 'hide who’s here', 'hidden by you', 'hidden by server', 'check again']},
  {id: 'x-find', tab: 'elsewhere', k: 'info', t: 'Search a conversation', d: 'Press Ctrl+F in the chat; Enter and Shift+Enter step through the matches.', a: ['find in chat', 'search chat', 'search messages', 'find message']},
  {id: 'x-message', tab: 'elsewhere', k: 'info', t: 'Message a person', d: 'Click their name, or press Ctrl+K and type @ and their name. Messages for later are in the envelope beside the server name.', a: ['direct message', 'dm', 'private message', 'pm', 'find a person', 'offline message']},
  {id: 'x-nick', tab: 'elsewhere', k: 'info', t: 'Nickname', d: 'Select your name at the bottom left, then Change nickname.', a: ['change name', 'rename me']},
  {id: 'x-notify', tab: 'elsewhere', k: 'info', t: 'Notifications for one conversation', d: 'Right-click a conversation on the left, or open Notifications in the ⋯ menu above the chat: All messages, Mentions only, Nothing, or Snooze for 1 hour, 8 hours, until 8:00 tomorrow or until you turn it back on.', a: ['snooze', 'mentions only', 'mute channel', 'mute conversation', 'mute dm', 'channel notifications']},
  {id: 'x-catchup', tab: 'elsewhere', k: 'info', t: 'Next unread and next mention', d: 'Alt Shift Down goes to the next unread conversation, Alt Shift M to the next mention, Alt Shift Up back to where you were.', a: ['next unread', 'next mention', 'catch up', 'back to live', 'jump to unread', 'unread shortcut']},
  {id: 'x-passwords', tab: 'elsewhere', k: 'info', t: 'Saved server passwords', d: 'Saved encrypted on this PC when a server accepts them, so you are not asked again. Right-click a server on the left to remove its password.', a: ['saved password', 'remember password', 'forget password', 'remove password', 'server password', 'channel password']},
  {id: 'x-shortcuts', tab: 'elsewhere', k: 'info', t: 'List of keyboard shortcuts', d: 'Press Ctrl+/ anywhere outside Settings to see every in-app shortcut.', a: ['cheat sheet', 'keys list']},
  {id: 'x-gather', tab: 'elsewhere', k: 'info', t: 'Gather windows', d: 'Brings every stream pop-out back onto this screen: press Ctrl+Shift+G, or open the layout menu above the streams. Pop-outs reopen where you left them.', a: ['pop-out', 'popout', 'pop out window', 'gather pop-outs', 'lost window', 'window off screen', 'second monitor', 'monitor unplugged', 'move windows', 'window position']},
  {id: 'x-record', tab: 'elsewhere', k: 'info', t: 'Record a call', d: 'REC is in the voice controls at the bottom left. Press it again to pause, or to stop and save.', a: ['record', 'recording', 'save audio', 'record voice']},
]

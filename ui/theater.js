// Load theater.css in the renderer and give the mount point a width and height.
// Streams are borrowed: only the host can stop tracks or close a peer connection.
import { createFeedStats } from './feed-stats.js';
import { createFeedState, describe } from './feed-state.js';
import { createCanvasLayout } from './canvas-layout.js';
import { captureFrame } from './snapshot.js';

const paths = {
  again: 'M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8 M21 3v5h-5 M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16 M8 16H3v5',
  wait: 'M21 12a9 9 0 1 1-6.219-8.56',
  pause: 'M15 3h3a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1h-3a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z M6 3h3a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z',
  alert: 'm21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3 M12 9v4 M12 17h.01',
  stop: 'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z M9 9h6v6H9z',
  soundstage: 'M3 10v4m4-8v12m5-15v18m5-14v10m4-8v6',
  grid: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  spotlight: 'M3 4h12v16H3z M18 4h3v6h-3z M18 14h3v6h-3z',
  canvas: 'M3 4h12v9H3z M10 11h11v9H10z',
  arrange: 'M4 12a8 8 0 1 0 2.4-5.7 M4 4v4.5h4.5',
  fit: 'M3 5h18v14H3z M7 9h10v6H7z',
  fill: 'M3 5h18v14H3z M7 10V8h3 M14 8h3v2 M17 14v2h-3 M10 16H7v-2',
  popout: 'M10 5H4v15h15v-6 M13 3h8v8 M21 3 10 14',
  choose: 'M3 4h5v5H3z M3 15h5v5H3z M4.5 17.6l1 1 1.8-2.3 M11 6.5h10 M11 17.5h10',
  close: 'M6 6l12 12M18 6 6 18',
  volume: 'M3 9h4l5-4v14l-5-4H3z M16 9q3 3 0 6 M19 6q6 6 0 12',
  muted: 'M3 9h4l5-4v14l-5-4H3z M16 10l5 5m0-5-5 5',
  play: 'M6 4v16l14-8z',
  stats: 'M3 12h4l3-7 4 14 3-7h4',
  gather: 'M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z M14 4v4 M18 4v4 M2 8h20',
  snapshot: 'M3 8h4l2-3h6l2 3h4v12H3z M15.5 13.5a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0',
};

/** @template {keyof HTMLElementTagNameMap} T @param {T} tag @param {string} part */
function element(tag, part, text = '') {
  const node = document.createElement(tag);
  node.className = `ss-${part}`;
  node.textContent = text;
  return node;
}

/** @param {keyof typeof paths} key */
function icon(key) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', paths[key]);
  svg.append(path);
  return svg;
}

/** "Maya · Game": who streams it. @param {string} name */
const streamerOf = name => name.split(' · ')[0];

/** @param {HTMLElement} control @param {string} text */
function label(control, text) {
  control.title = text;
  control.setAttribute('aria-label', text);
}

/** @param {keyof typeof paths} key @param {string} title @param {() => void} action */
function button(key, title, action, caption = '') {
  const control = element('button', key);
  control.type = 'button';
  label(control, title);
  control.append(icon(key));
  if (caption) control.append(element('span', 'caption', caption));
  control.addEventListener('click', action);
  return control;
}

/** Width of a tile's HUD controls in one row, padding included. @param {HTMLElement} tile */
function controlsWidth(tile) {
  const hud = tile.querySelector('.ss-hud');
  if (!hud) return 0;
  const style = getComputedStyle(hud);
  let width = parseFloat(style.paddingInlineStart) + parseFloat(style.paddingInlineEnd);
  let count = 0;
  for (const child of hud.children) {
    if (child.classList.contains('ss-name') || !child.getClientRects().length) continue;
    // The volume slider shrinks to 48px before anything wraps.
    width += child.classList.contains('ss-level') ? 48 : child.getBoundingClientRect().width;
    count++;
  }
  return Math.ceil(width + Math.max(0, count - 1) * (parseFloat(style.columnGap) || 0));
}

// Fit the largest set of uncropped 16:9 pictures. Below the usable HUD width
// or height, let the wall scroll instead of shrinking the controls further.
/** @param {HTMLElement} wall @param {number} count */
function fitGrid(wall, count) {
  const { clientWidth: width, clientHeight: height } = wall;
  if (!count || !width || !height) return;
  const gap = parseFloat(getComputedStyle(wall).gap);
  const limit = Math.max(1, Math.floor((width + gap) / (252 + gap)));
  let best = -Infinity;
  let columns = 1;
  for (let n = 1; n <= Math.min(count, limit); n++) {
    const rows = Math.ceil(count / n);
    const cell = (width + gap) / n - gap;
    const available = (height + gap) / rows - gap - (cell < 290 ? 62 : 42);
    const size = Math.min(cell, available * 16 / 9);
    if (size >= best) {
      best = size;
      columns = n;
    }
  }
  const rows = Math.ceil(count / columns);
  wall.style.setProperty('--ss-width', `calc((100% - ${(columns - 1) * gap}px) / ${columns})`);
  const hud = wall.querySelector('.ss-hud')?.getBoundingClientRect().height ?? 0;
  // The host may lower the picture floor for a compact wall (a file on the
  // stage), so tiles and their controls never spill out of the wall's row.
  const floor = parseFloat(getComputedStyle(wall).getPropertyValue('--ss-min-picture')) || 100;
  const picture = Math.max(floor, (height + gap) / rows - gap - hud);
  wall.style.setProperty('--ss-picture', `${Math.floor(picture)}px`);
}

/**
 * @typedef {string | number} StreamId
 * @typedef {{id: StreamId, name: string, stream: MediaStream, volume?: number, muted?: boolean}} Source
 * @typedef {{tile: HTMLElement, play: () => Promise<void>}} Player
 * @typedef {{streams: Source[], spotlightId: StreamId | null}} Selection
 * @typedef {{tracks: Map<StreamId, MediaStreamTrack>,
 *   current: (id: StreamId, track: MediaStreamTrack) => boolean}} Subset
 */

/**
 * Pop-out runs in the click gesture; null means all streams and a Subset is a
 * user-chosen set pinned to the exact video tracks shown when it was chosen:
 * it never gains streams or adopts a replacement track. Teardown fires
 * after detachment (closed, removed, ended, replaced or destroyed). Initial
 * volume is 0..1; a replacement keeps the existing mix and position.
 * @param {HTMLElement} host
 * Snapshot saves or copies one native-size PNG of a feed: 'arm' is called
 * synchronously in the click, then 'save' or 'copy' (Shift+click) with the
 * PNG and the streamer's name. Defaults to the main window's bridge.
 * @param {{streams?: Source[], onPopout?: (id: StreamId|Subset|null, selection: Selection) => void,
 *   onTeardown?: (id: StreamId, reason: string, stream: MediaStream) => void,
 *   output?: {subscribe: (fn: (sinkId: string|null) => void) => () => void},
 *   onSnapshot?: (op: 'arm'|'save'|'copy', png?: Uint8Array, streamer?: string) => any,
 *   onGather?: () => void, popouts?: () => {native: number, browser: number, movable: boolean}, onRetry?: (id: StreamId) => void, canRetry?: (id: StreamId) => boolean,
 *   probe?: (id: StreamId) => Promise<import('./feed-state.js').Sample|null>|undefined}} [options]
 * onRetry asks for one stalled or disconnected feed again; probe reads that
 * feed's peer counters, only when its picture went quiet (ui/feed-state.js).
 */
export function createTheater(host, { streams = [], onPopout, onTeardown, output, controls = null, onGather, popouts, onRetry, canRetry = () => true, probe,
  onSnapshot = typeof window.stage?.snapshot === 'function' ? window.stage.snapshot : undefined } = {}) {
  const feeds = new Map();
  /** @type {StreamId | null} */
  let spotlightId = null;
  // The layout the wall returns to; a spotlight sits on top of it.
  /** @type {'grid' | 'canvas'} */
  let layout = 'grid';
  let destroyed = false;
  let deaf = false;
  function setDeaf(value) {
    deaf = value;
    for (const feed of feeds.values()) feed.gate();
  }
  // Voice-over-stream ducking: every stream plays at its own volume times
  // (1 - duck). The owner sets the target attenuation (0..0.8) while others
  // talk and 0 afterwards; it is reached in 20 ms steps (about 120 ms down
  // and 360 ms back up over the full range). Each slider keeps its value.
  let duck = 0, duckTarget = 0, duckTimer = 0;
  /** @param {number} amount */
  function setDucking(amount) {
    const target = Number.isFinite(amount) ? Math.max(0, Math.min(0.8, amount)) : 0;
    if (destroyed || target === duckTarget) return;
    duckTarget = target;
    if (!duckTimer) duckTimer = setInterval(stepDuck, 20);
  }
  function stepDuck() {
    duck = duckTarget > duck ? Math.min(duckTarget, duck + 0.8 / 6) : Math.max(duckTarget, duck - 0.8 / 18);
    for (const feed of feeds.values()) feed.applyVolume();
    if (duck === duckTarget) {
      clearInterval(duckTimer);
      duckTimer = 0;
    }
  }
  // With `output`, stream audio plays only on the confirmed chosen speakers
  // (null: silent until chosen). Without it, playback is unmanaged.
  /** @type {string | null | undefined} */
  let sink = output ? null : undefined;
  const root = element('section', 'theater');
  root.setAttribute('aria-label', 'Soundstage');
  root.tabIndex = -1;
  const header = element('div', 'header');
  const title = element('strong', 'title', 'Soundstage');
  const count = element('span', 'count');
  count.setAttribute('role', 'status');
  const modes = element('div', 'modes');
  modes.setAttribute('role', 'group');
  modes.setAttribute('aria-label', 'Stream layout');
  const grid = button('grid', 'Grid', () => setLayout('grid'), 'Grid');
  const spot = button('spotlight', 'Spotlight', () => setSpotlight(spotlightId ?? feeds.keys().next().value), 'Spotlight');
  const free = button('canvas', 'Canvas: move, resize and overlap streams freely', () => setLayout('canvas'), 'Canvas');
  const arrange = button('arrange', 'Reset layout: arrange every stream in a tidy grid and fit whole pictures', resetCanvas, 'Reset');
  const popAll = button('popout', 'Pop out all streams', () => popout(null));
  const size = element('input', 'size');
  size.type = 'range';
  size.min = '24'; size.max = '46'; size.value = '30';
  label(size, 'Filmstrip size');
  size.oninput = () => root.style.setProperty('--ss-strip', `${size.value}%`);
  const stage = element('div', 'stage');
  const wall = element('div', 'wall');
  const empty = element('div', 'empty', 'Choose a stream in the channel to start watching.');
  empty.prepend(element('strong', 'title', 'No streams open'));
  modes.append(grid, spot, free);
  const chooser = createChooser();
  header.append(icon('soundstage'), title, count, modes, arrange, size, chooser.trigger, popAll);
  stage.append(wall, empty);
  root.append(header, stage, chooser.panel);
  host.append(root);
  // Main window (contract on-air §6.2): one Layout menu button and Pop out sit
  // in the host's own header row; the theater never draws over that header.
  const layoutMenu = controls ? createLayoutMenu(controls) : null;

  /** @param {HTMLElement} place */
  function createLayoutMenu(place) {
    const trigger = element('button', 'layout');
    trigger.type = 'button';
    const glyph = icon('grid');
    const caption = element('span', 'caption', 'Grid');
    trigger.append(glyph, caption);
    const panel = element('div', 'layoutmenu');
    panel.id = `ss-layout-${Math.random().toString(36).slice(2)}`;
    panel.popover = 'auto';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'Stream layout');
    panel.tabIndex = -1;
    trigger.popoverTargetElement = panel;
    trigger.setAttribute('aria-haspopup', 'dialog');
    trigger.setAttribute('aria-expanded', 'false');
    trigger.setAttribute('aria-controls', panel.id);
    const sizeRow = element('label', 'sizerow');
    sizeRow.append(element('span', 'sizelabel', 'Filmstrip size'), size);
    chooser.trigger.append(element('span', 'caption', 'Choose streams to pop out'));
    // Native pop-outs back onto this screen; shown only while one is open.
    const gather = button('gather', 'Gather windows', () => { panel.hidePopover(); onGather?.(); }, 'Gather windows');
    gather.setAttribute('aria-keyshortcuts', 'Control+Shift+G');
    const gatherKeys = element('small', 'gatherkeys', 'Ctrl Shift G');
    gatherKeys.setAttribute('aria-hidden', 'true');
    gather.append(gatherKeys);
    const gatherNote = element('p', 'gathernote');
    gatherNote.id = `${panel.id}-gather`;
    gather.setAttribute('aria-describedby', gatherNote.id);
    gather.hidden = gatherNote.hidden = true;
    panel.append(modes, arrange, sizeRow, chooser.trigger, gather, gatherNote);
    place.append(trigger, popAll, panel);
    let current = '';
    panel.addEventListener('beforetoggle', event => {
      if (event.newState !== 'open') return;
      const { native = 0, browser = 0, movable = true } = popouts?.() ?? {};
      gather.hidden = gatherNote.hidden = !onGather || !native;
      gather.disabled = !movable;
      gatherNote.textContent = !movable ? 'On Wayland your desktop places windows. Move a pop-out with its window menu.'
        : `Brings every pop-out back onto this screen. Sizes are kept.${browser ? ' Views open in your browser stay where they are.' : ''}`;
    });
    panel.addEventListener('toggle', event => {
      const open = event.newState === 'open';
      trigger.setAttribute('aria-expanded', String(open));
      if (open) (modes.querySelector('[aria-pressed="true"]:not([hidden])') ?? modes.querySelector('button:not([hidden])'))?.focus();
      else if (!destroyed && panel.contains(document.activeElement)) trigger.focus();
    });
    panel.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      panel.hidePopover();
      trigger.focus();
    });
    return {
      sync() {
        const mode = spotlightId !== null ? 'spotlight' : freeform() ? 'canvas' : 'grid';
        trigger.hidden = modes.hidden;
        sizeRow.hidden = size.hidden;
        if (mode === current) return;
        current = mode;
        const name = { grid: 'Grid', spotlight: 'Spotlight', canvas: 'Canvas' }[mode];
        glyph.firstElementChild?.setAttribute('d', paths[mode]);
        caption.textContent = name;
        label(trigger, `Stream layout: ${name}`);
      },
      close() { if (panel.matches(':popover-open')) panel.hidePopover(); },
      remove() {
        this.close();
        trigger.remove();
        popAll.remove();
        panel.remove();
      },
    };
  }
  // A canvas tile is never narrower than one row of its own HUD controls
  // (so the title gets a row above them at most) and keeps a usable picture.
  const canvas = createCanvasLayout(wall, {
    onReorder: reorder,
    minimum: tile => ({ w: Math.max(200, controlsWidth(tile) + 4), h: 150 }),
  });

  /** @param {{video: HTMLVideoElement} | undefined} feed */
  const liveTrack = feed => feed?.video.srcObject?.getVideoTracks().find(track => track.readyState === 'live');

  // Pick some of the open streams for one new pop-out. Nothing starts checked
  // and nothing is remembered; Escape, Cancel or clicking away changes nothing.
  // Each row keeps the exact video track it showed: a stream that ends or is
  // replaced meanwhile is unchecked and must be chosen again.
  function createChooser() {
    const trigger = button('choose', 'Choose streams to pop out', () => {});
    const panel = element('div', 'chooser');
    panel.id = `ss-chooser-${Math.random().toString(36).slice(2)}`;
    panel.popover = 'auto';
    panel.setAttribute('role', 'dialog');
    // A click on the panel's background keeps key events inside the panel.
    panel.tabIndex = -1;
    trigger.popoverTargetElement = panel;
    trigger.setAttribute('aria-haspopup', 'dialog');
    trigger.setAttribute('aria-expanded', 'false');
    trigger.setAttribute('aria-controls', panel.id);
    const heading = element('h2', 'chooser-title', 'Pop out streams');
    heading.id = `${panel.id}-title`;
    const note = element('p', 'chooser-note', 'Only the checked streams open in the new window. Audio stays here.');
    note.id = `${panel.id}-note`;
    panel.setAttribute('aria-labelledby', heading.id);
    panel.setAttribute('aria-describedby', note.id);
    const list = element('div', 'choices');
    list.setAttribute('role', 'group');
    list.setAttribute('aria-labelledby', heading.id);
    const alert = element('p', 'chooser-alert');
    alert.setAttribute('role', 'alert');
    alert.hidden = true;
    const tally = element('span', 'tally');
    tally.setAttribute('role', 'status');
    const cancel = element('button', 'cancel', 'Cancel');
    cancel.type = 'button';
    const confirm = element('button', 'confirm', 'Pop out');
    confirm.type = 'button';
    const actions = element('div', 'chooser-actions');
    actions.append(tally, cancel, confirm);
    panel.append(heading, note, list, alert, actions);
    /** @type {Map<StreamId, {track: MediaStreamTrack | undefined, input: HTMLInputElement, row: HTMLElement, state: HTMLElement, caption: HTMLElement}>} */
    const rows = new Map();
    const isOpen = () => panel.matches(':popover-open');

    function offer(feed) {
      const row = element('label', 'choice');
      const input = element('input', 'check');
      input.type = 'checkbox';
      const caption = element('bdi', 'choice-name', feed.name);
      const state = element('span', 'choice-state');
      row.append(input, caption, state);
      input.addEventListener('change', () => {
        if (input.checked && state.textContent === 'Changed') mark(entry, '');
        tallyUp();
      });
      const entry = { track: liveTrack(feed), input, row, state, caption };
      rows.set(feed.id, entry);
      mark(entry, entry.track ? '' : 'No video');
      return row;
    }
    /** @param {string} reason empty when selectable */
    function mark(entry, reason) {
      entry.input.checked &&= !reason;
      entry.input.disabled = Boolean(reason) && reason !== 'Changed';
      entry.state.textContent = reason;
      entry.row.classList.toggle('ss-stale', Boolean(reason));
    }
    function tallyUp() {
      const picked = [...rows.values()].filter(r => r.input.checked).length;
      const usable = [...rows.values()].filter(r => !r.input.disabled).length;
      tally.textContent = `${picked} of ${usable} selected`;
      confirm.disabled = !picked;
      confirm.textContent = picked ? `Pop out ${picked}` : 'Pop out';
      confirm.setAttribute('aria-label', picked === 1 ? 'Pop out 1 stream' : `Pop out ${picked} streams`);
    }
    function warn(text) {
      alert.textContent = text;
      alert.hidden = !text;
    }

    // Compare each row with what the theater shows now. Returns the names
    // that no longer match; new feeds are listed unchecked, never selected.
    function reconcile() {
      const changed = [];
      for (const [id, entry] of rows) {
        const feed = feeds.get(id);
        if (feed) entry.caption.textContent = feed.name;
        if (entry.state.textContent === 'Ended') continue;
        const track = liveTrack(feed);
        if (feed && track && track === entry.track) continue;
        if (entry.input.checked) changed.push(entry.caption.textContent);
        if (!feed || !track) mark(entry, 'Ended');
        else {
          // Offer the new source as a fresh, unchecked choice.
          entry.track = track;
          mark(entry, 'Changed');
        }
      }
      for (const feed of feeds.values()) if (!rows.has(feed.id)) list.append(offer(feed));
      tallyUp();
      return changed;
    }

    panel.addEventListener('beforetoggle', event => {
      if (event.newState !== 'open') return;
      rows.clear();
      list.replaceChildren(...[...feeds.values()].map(offer));
      warn('');
      tallyUp();
    });
    panel.addEventListener('toggle', event => {
      const open = event.newState === 'open';
      trigger.setAttribute('aria-expanded', String(open));
      if (open) {
        list.querySelector('input:enabled')?.focus();
        return;
      }
      rows.clear();
      list.replaceChildren();
      if (destroyed) return;
      refresh();
      if (!restore) return;
      restore = false;
      const target = [trigger, popAll].find(control => !control.hidden) ?? root;
      if (!root.contains(document.activeElement) || document.activeElement?.closest('[hidden]')) target.focus();
    });
    // Shift+Tab from the list returns to the trigger while the list stays open.
    trigger.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || !isOpen()) return;
      event.preventDefault();
      event.stopPropagation();
      panel.hidePopover();
    });
    let restore = false;
    function dismiss() {
      restore = true;
      trigger.focus();
      if (isOpen()) panel.hidePopover();
    }
    function submit() {
      const stale = reconcile();
      if (stale.length) {
        warn(`${stale.join(', ')} changed or ended. Nothing opened; check your choice again.`);
        return;
      }
      const ids = [...feeds.keys()].filter(id => rows.get(id)?.input.checked);
      if (!ids.length) return;
      const tracks = new Map(ids.map(id => [id, rows.get(id).track]));
      /** @type {Subset} */
      const subset = Object.freeze({
        tracks,
        current: (id, track) => !destroyed && tracks.get(id) === track && liveTrack(feeds.get(id)) === track,
      });
      const selection = {
        spotlightId: tracks.has(spotlightId) ? spotlightId : null,
        streams: ids.map(id => {
          const { name, video, userMuted, volume } = feeds.get(id);
          return { id, name, stream: video.srcObject, muted: userMuted(), volume: volume() };
        }),
      };
      dismiss();
      onPopout?.(subset, selection);
    }
    cancel.addEventListener('click', dismiss);
    confirm.addEventListener('click', submit);
    panel.addEventListener('keydown', event => {
      if (event.defaultPrevented || event.isComposing) return;
      const plain = !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey;
      const inputs = [...list.querySelectorAll('input:enabled')];
      const at = inputs.indexOf(document.activeElement);
      if (event.key === 'Escape') dismiss();
      else if (event.key === 'Enter' && plain && at >= 0) {
        if (!confirm.disabled) submit();
      } else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && plain && at >= 0) {
        const step = event.key === 'ArrowDown' ? 1 : -1;
        inputs[(at + step + inputs.length) % inputs.length].focus();
      } else return;
      // Keep the theater (spotlight) and the call view from seeing the key.
      event.preventDefault();
      event.stopPropagation();
    });
    // Moving focus elsewhere in the app closes the list without acting.
    panel.addEventListener('focusout', event => {
      const next = event.relatedTarget;
      if (isOpen() && next instanceof Node && !panel.contains(next) && next !== trigger) panel.hidePopover();
    });
    return {
      trigger, panel, isOpen,
      update() { if (isOpen()) reconcile(); },
      close() { if (isOpen()) panel.hidePopover(); },
    };
  }

  /** @param {StreamId | null} id */
  function selectionFor(id = null) {
    const selection = id === null ? [...feeds.values()] : [feeds.get(id)];
    return {
      spotlightId: id === null ? spotlightId : null,
      // Feeds without a connection right now: an open pop-out keeps its place.
      holding: new Map(selection.filter(feed => feed.link).map(feed => [feed.id, feed.link])),
      streams: selection.filter(feed => !feed.link).map(({ id, name, video, userMuted, volume }) => ({
        id, name, stream: video.srcObject, muted: userMuted(), volume: volume(),
      })),
    };
  }

  function popout(id) {
    onPopout?.(id, selectionFor(id));
  }

  const freeform = () => layout === 'canvas' && spotlightId === null;
  function fit() {
    if (spotlightId !== null) return;
    // Canvas rects are normalized: a resized wall rescales every tile.
    if (layout === 'canvas') canvas.render();
    else fitGrid(wall, feeds.size);
  }
  const observer = new ResizeObserver(fit);
  observer.observe(wall);

  function refresh() {
    const n = feeds.size;
    if (n === 0 && layout === 'canvas') {
      layout = 'grid';
      canvas.leave('grid');
    }
    empty.hidden = n !== 0;
    wall.hidden = n === 0;
    // Canvas works from one stream; spotlight needs a second one.
    modes.hidden = n === 0;
    spot.hidden = n < 2;
    stage.classList.toggle('ss-canvas', freeform());
    wall.classList.toggle('ss-reorderable', layout === 'grid' && spotlightId === null && n > 1);
    free.setAttribute('aria-pressed', String(freeform()));
    arrange.hidden = !freeform();
    popAll.hidden = !onPopout || [...feeds.values()].filter(feed => !feed.link).length < 2;
    // With two streams, single and all cover every choice.
    chooser.trigger.hidden = !onPopout || n === 0 || (n < 3 && !chooser.isOpen());
    if (n === 0) chooser.close();
    else chooser.update();
    const text = n === 1 ? '1 stream' : `${n} streams`;
    if (count.textContent !== text) count.textContent = text;
    stage.classList.toggle('ss-focused', spotlightId !== null);
    size.hidden = spotlightId === null;
    grid.setAttribute('aria-pressed', String(spotlightId === null && layout === 'grid'));
    spot.setAttribute('aria-pressed', String(spotlightId !== null));
    for (const feed of feeds.values()) {
      const selected = feed.id === spotlightId;
      feed.focus.hidden = n < 2;
      feed.focus.setAttribute('aria-pressed', String(selected));
      feed.focus.title = selected ? 'Return to grid (Esc)' : `Spotlight ${feed.name}`;
    }
    layoutMenu?.sync();
    fit();
    spotlightChanged();
  }

  // The feed a clip buffer would follow: the spotlight, or the only stream
  // open. Listeners hear about every change of that feed or of its live
  // video track (replaced, ended), never about layout-only changes.
  const spotlightListeners = new Set();
  let spotlightSeen = { id: null, track: null };
  function spotlightFeed() {
    const id = spotlightId ?? (feeds.size === 1 ? feeds.keys().next().value : null);
    return id === null || id === undefined ? null : feeds.get(id) ?? null;
  }
  /** @returns {MediaStreamTrack | null} */
  function spotlightTrack() {
    return destroyed ? null : liveTrack(spotlightFeed()) ?? null;
  }
  function spotlightChanged() {
    const feed = destroyed ? null : spotlightFeed();
    const now = { id: feed?.id ?? null, track: feed ? liveTrack(feed) ?? null : null };
    if (now.id === spotlightSeen.id && now.track === spotlightSeen.track) return;
    spotlightSeen = now;
    for (const fn of [...spotlightListeners]) {
      try { fn({ id: now.id, name: feed?.name ?? '', track: now.track }); } catch { /* a listener never breaks the theater */ }
    }
  }
  /** @param {(spot: {id: StreamId|null, name: string, track: MediaStreamTrack|null}) => void} fn @returns {() => void} */
  function onSpotlightChange(fn) {
    if (typeof fn !== 'function' || destroyed) return () => {};
    spotlightListeners.add(fn);
    return () => { spotlightListeners.delete(fn); };
  }

  // A state-preserving move keeps playback, keyboard focus and tab order intact.
  /** @param {Player} feed @param {HTMLElement} parent @param {Node|null} before */
  function move(feed, parent, before) {
    if (parent.moveBefore) parent.moveBefore(feed.tile, before);
    else {
      parent.insertBefore(feed.tile, before);
      feed.play();
    }
  }

  /** @param {StreamId|null} [id] */
  function setSpotlight(id = null) {
    if (id === spotlightId || (id !== null && (!feeds.has(id) || feeds.size < 2))) return;
    const previous = feeds.get(spotlightId);
    const next = feeds.get(id);
    const active = document.activeElement;
    if (previous) {
      const order = [...feeds.values()];
      const after = order[order.indexOf(previous) + 1];
      move(previous, wall, after?.tile ?? null);
    }
    // Leaving a spotlight always lands on the grid; entering one parks the canvas.
    if (id === null) {
      layout = 'grid';
      canvas.leave('grid');
    } else canvas.leave('off');
    if (next) move(next, stage, wall);
    spotlightId = id;
    refresh();
    keep(active);
  }
  /** @param {Element | null} active */
  function keep(active) {
    if (active instanceof HTMLElement && root.contains(active)) {
      active.focus({ preventScroll: true });
      if (!freeform()) active.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }

  /**
   * Grid or canvas. Canvas starts every unplaced tile where it is on screen
   * right now (grid cell or spotlight/filmstrip box), so nothing jumps.
   * @param {'grid' | 'canvas'} next
   */
  function setLayout(next) {
    if (next === 'canvas' && !feeds.size) return;
    if (layout === next && spotlightId === null) return;
    const active = document.activeElement;
    const seen = new Map([...feeds].map(([id, feed]) => [id, feed.tile.getBoundingClientRect()]));
    if (spotlightId !== null) {
      const previous = feeds.get(spotlightId);
      const order = [...feeds.values()];
      move(previous, wall, order[order.indexOf(previous) + 1]?.tile ?? null);
      spotlightId = null;
    }
    layout = next;
    if (next === 'grid') canvas.leave('grid');
    refresh();
    if (next === 'canvas') canvas.enter(seen);
    keep(active);
  }
  function resetCanvas() {
    for (const feed of feeds.values()) feed.setFill(false);
    canvas.arrange([...feeds.keys()]);
  }
  // Grid drag-to-reorder: swap two tiles in place, playback untouched.
  /** @param {StreamId} from @param {StreamId} to */
  function reorder(from, to) {
    const a = feeds.get(from), b = feeds.get(to);
    if (!a || !b || a === b || spotlightId !== null || layout !== 'grid') return;
    const active = document.activeElement;
    const after = a.tile.nextSibling;
    if (after === b.tile) move(b, wall, a.tile);
    else {
      move(a, wall, b.tile);
      move(b, wall, after);
    }
    const order = [...wall.children].map(tile => [...feeds.values()].find(feed => feed.tile === tile)).filter(Boolean);
    feeds.clear();
    for (const feed of order) feeds.set(feed.id, feed);
    refresh();
    keep(active);
  }

  root.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.defaultPrevented || spotlightId === null) return;
    event.preventDefault();
    event.stopPropagation();
    setSpotlight(null);
  });

  /** @param {StreamId} id */
  function removeStream(id, reason = 'removed') {
    const feed = feeds.get(id);
    if (!feed) return;
    const restore = root.contains(document.activeElement);
    const stream = feed.video.srcObject;
    feed.detach();
    canvas.remove(id);
    feed.tile.remove();
    feeds.delete(id);
    if (id === spotlightId) spotlightId = null;
    if (!destroyed) {
      if (feeds.size === 1 && spotlightId !== null) setSpotlight(null);
      else refresh();
      if (restore && (!root.contains(document.activeElement) || !document.activeElement?.getClientRects().length)) {
        const fallback = root.querySelector('.ss-close');
        (fallback instanceof HTMLElement ? fallback : root).focus();
      }
    }
    onTeardown?.(id, reason, stream);
  }

  /** @param {Source} source */
  function addStream({ id, name, stream, volume = 1, muted, local = false }) {
    if (destroyed) throw new Error('Soundstage has been destroyed');
    if ((typeof id !== 'string' && !Number.isFinite(id)) || !(stream instanceof MediaStream)) {
      throw new TypeError('Expected a string or numeric id and a MediaStream');
    }
    const old = feeds.get(id);
    if (old?.video.srcObject === stream) {
      old.rename(name);
      return;
    }
    const tile = element('div', 'tile');
    tile.setAttribute('role', 'group');
    const picture = element('div', 'picture');
    const video = element('video', 'video');
    video.playsInline = true;
    // The user's mix is separate from the routing gate; never conflate them.
    let userMuted = old ? old.userMuted() : Boolean(muted);
    let routed = sink === undefined, want = sink, switching = false;
    // Chromium opens a remote WebRTC player's audio output on the system
    // default device when it starts playing and ignores a sink set before
    // that, while sinkId still reports the choice. So the sink is applied only
    // to a playing player, as a real change of its sinkId, and the feed stays
    // gated until that succeeded. `trusted`: this player's audio follows its
    // sinkId (switched since it started, for the audio tracks in `heard`).
    let started = false, trusted = false, heard = '', retried;
    const audioKey = () => stream.getAudioTracks().map(track => track.id).join();
    const gate = () => { video.muted = deaf || userMuted || !routed; };
    gate();
    // The slider's value (0..1). What plays is this times the ducking factor.
    let userVolume = old ? old.volume() : (Number.isFinite(volume) ? Math.max(0, Math.min(1, volume)) : 1);
    const applyVolume = () => { video.volume = Math.max(0, Math.min(1, userVolume * (1 - duck))); };
    applyVolume();
    const message = element('span', 'message');
    message.setAttribute('role', 'status');
    const retry = button('play', 'Play stream', () => play(), 'Play stream');
    retry.hidden = true;
    // What this feed is doing, in words, with Retry for this feed only.
    const plate = element('div', 'state');
    const plateIcon = icon('wait');
    const plateTitle = element('strong', 'state-title');
    plateTitle.setAttribute('aria-hidden', 'true');
    const said = element('span', 'state-said');
    said.setAttribute('role', 'status');
    const plateNote = element('span', 'state-note');
    const again = button('again', 'Retry', () => { if (again.getAttribute('aria-disabled') !== 'true') onRetry?.(id); }, 'Retry this stream');
    plate.append(plateIcon, plateTitle, said, plateNote, again);
    const state = createFeedState(video, { local, probe: probe && (() => probe(id)), onChange: () => status() });
    /** Set by the host while the connection is down. @type {{phase: string, detail?: string} | null} */
    let link = null;
    function showState() {
      const phase = link?.phase ?? state.state;
      const camera = link || stream.getVideoTracks().some(track => track.readyState === 'live') || !stream.getAudioTracks().length;
      // Playback that needs a click has its own button.
      const view = retry.hidden && camera ? describe(phase, { why: state.why, detail: link?.detail, local, name: streamerOf(feed.name), quiet: state.quiet }) : null;
      tile.dataset.state = phase;
      plateTitle.textContent = view?.title ?? '';
      if (view) plateIcon.firstElementChild.setAttribute('d', paths[view.icon]);
      // Changes only with the state, so screen readers hear it once.
      if (said.textContent !== (view?.said ?? '')) said.textContent = view?.said ?? '';
      plateNote.textContent = view?.detail ?? '';
      plateNote.hidden = !plateNote.textContent;
      const focused = document.activeElement === again;
      again.hidden = !view?.retry || !onRetry || !canRetry(id);
      // Frames came back under a focused Retry: keep the keyboard here.
      if (focused && again.hidden) info.focus();
      const busy = phase === 'retrying';
      again.setAttribute('aria-disabled', String(busy));
      again.querySelector('.ss-caption').textContent = busy ? 'Retrying' : 'Retry this stream';
      label(again, busy ? `Retrying ${feed.name}` : `Retry ${feed.name}: watch this stream again`);
      plate.classList.toggle('ss-empty-state', !view);
    }
    // Stream info is per feed and on demand; a replacement keeps the choice.
    const stats = createFeedStats(video, { local });
    picture.append(video, stats.node, message, retry, plate);
    const hud = element('div', 'hud');
    const caption = element('bdi', 'name');
    const info = button('stats', '', () => showInfo(!stats.shown));
    info.setAttribute('aria-controls', stats.node.id);
    /** @param {boolean} on */
    function showInfo(on) {
      if (on) stats.show();
      else stats.hide();
      info.setAttribute('aria-pressed', String(stats.shown));
      if (stats.shown) info.setAttribute('aria-describedby', stats.node.id);
      else info.removeAttribute('aria-describedby');
    }
    const mute = button('volume', '', () => {
      if (!userVolume) {
        userVolume = lastVolume;
        applyVolume();
        userMuted = false;
      } else userMuted = !userMuted;
      gate();
      mix();
    });
    const level = element('input', 'level');
    level.type = 'range';
    level.min = '0';
    level.max = '100';
    const percent = element('span', 'percent');
    percent.setAttribute('aria-hidden', 'true');
    // Fit shows the whole picture (letterboxed); Fill covers the tile's shape
    // edge to edge and may crop. A replacement keeps the choice.
    const shape = button('fit', '', () => setFill(!fill));
    let fill = false;
    /** @param {boolean} on */
    function setFill(on) {
      fill = on;
      tile.classList.toggle('ss-fill', on);
      shape.replaceChildren(icon(on ? 'fill' : 'fit'));
      shape.setAttribute('aria-pressed', String(on));
      shape.setAttribute('aria-label', `Fill tile: ${feed.name}`);
      shape.title = on ? 'Fill: picture covers the tile and may be cropped. Click to fit the whole picture'
        : 'Fit: whole picture shown. Click to fill the tile';
    }
    const focus = button('spotlight', '', () => setSpotlight(spotlightId === id ? null : id));
    const pop = button('popout', '', () => popout(id));
    pop.hidden = !onPopout;
    const close = button('close', '', () => removeStream(id, 'closed'));
    // Snapshot: save the current frame at the stream's native size to
    // Downloads; Shift+click copies it to the clipboard instead.
    const snap = button('snapshot', '', event => void snapshot(event.shiftKey));
    snap.hidden = !onSnapshot;
    const shutter = element('span', 'shutter');
    const note = element('span', 'snap-note');
    note.setAttribute('role', 'status');
    note.hidden = true;
    picture.append(shutter, note);
    let shooting = false, noteTimer = 0;
    function tell(text) {
      note.textContent = text;
      note.hidden = false;
      clearTimeout(noteTimer);
      noteTimer = setTimeout(() => { note.hidden = true; }, 2800);
    }
    /** @param {boolean} copy */
    async function snapshot(copy) {
      if (!onSnapshot || shooting) return;
      onSnapshot('arm');
      shooting = true;
      snap.setAttribute('aria-busy', 'true');
      try {
        // Shutter: one short flash the moment the frame is held (before the encode).
        const flash = () => {
          if (feeds.get(id) !== feed) return;
          tile.classList.remove('ss-flash');
          void shutter.offsetWidth;
          tile.classList.add('ss-flash');
        };
        let shot;
        try { shot = await captureFrame(video, flash); } catch { tell('No video frame to capture yet.'); return; }
        if (feeds.get(id) !== feed) return;
        const streamer = streamerOf(feed.name);
        let result;
        try { result = await onSnapshot(copy ? 'copy' : 'save', new Uint8Array(shot.png), streamer); } catch { result = null; }
        if (feeds.get(id) !== feed) return;
        if (!result || result.error) tell(result?.error || 'Could not save the snapshot.');
        else tell(copy ? `Copied ${result.width}×${result.height} frame to clipboard` : `Saved ${result.width}×${result.height} snapshot to Downloads`);
      } finally {
        shooting = false;
        snap.removeAttribute('aria-busy');
      }
    }
    shutter.addEventListener('animationend', () => tile.classList.remove('ss-flash'));
    hud.append(caption, info, shape, snap, mute, level, percent, focus, pop, close);
    tile.append(picture, hud);
    const feed = {
      id, name, tile, video, focus, play, detach, rename, route, gate, setFill, applyVolume,
      get link() { return link; }, hold,
      userMuted: () => userMuted, volume: () => userVolume, info: () => stats.shown, fill: () => fill,
    };
    let lastVolume = userVolume || 1;
    function mix() {
      const silent = userMuted || userVolume === 0;
      const away = sink !== undefined && !routed && !switching && (started || want === null) && !mute.disabled
        ? ' (speakers unavailable)' : '';
      if (userVolume) lastVolume = userVolume;
      mute.replaceChildren(icon(silent || mute.disabled ? 'muted' : 'volume'));
      label(mute, mute.disabled ? `No audio for ${feed.name}` : `${silent ? 'Unmute' : 'Mute'} ${feed.name}${away}`);
      level.value = String(Math.round(userVolume * 100));
      percent.textContent = `${level.value}%`;
      level.setAttribute('aria-valuetext', `${percent.textContent}${userMuted ? ', muted' : ''}${away}`);
      level.title = `Volume: ${percent.textContent}${away}`;
      hud.classList.toggle('ss-silent', silent);
    }
    level.addEventListener('input', () => {
      userVolume = level.valueAsNumber / 100;
      applyVolume();
      userMuted = false;
      gate();
      mix();
    });
    // Apply the chosen speakers before any stream audio becomes audible.
    // One setSinkId at a time; the latest choice wins.
    function route() {
      if (sink === undefined) return;
      want = sink;
      routed = false;
      // Without speakers the sound server may move the output elsewhere.
      if (want === null) trusted = false;
      gate();
      if (started && !switching) void switchSink();
      mix();
    }
    async function switchSink() {
      switching = true;
      try {
        for (;;) {
          const target = want;
          if (target === null || !started) return;
          // Setting the current sinkId again changes nothing: rebind instead.
          // A player opens on the system default anyway.
          if (target && video.sinkId === target && !trusted && retried !== target) return void rebind(target);
          let ok = true;
          try { await video.setSinkId(target); } catch { ok = false; }
          if (destroyed || feeds.get(id) !== feed) return;
          if (want !== target || !started) continue;
          // Chromium may refuse to move a live WebRTC player: rebind it once.
          if (!ok && retried !== target && video.srcObject === stream) return void rebind(target);
          // Stay muted rather than play on another device. A missing device
          // is reported by the voice route and the device watch.
          if (!ok) return;
          trusted = true;
          heard = audioKey();
          retried = undefined;
          routed = true;
          gate();
          return;
        }
      } finally {
        switching = false;
        if (feeds.get(id) === feed) mix();
      }
    }
    // Reopen the player's audio output while gated: unbound, its sinkId is
    // reset without touching any output, and verify() applies the sink again
    // once it plays.
    async function rebind(target) {
      retried = target;
      started = trusted = false;
      video.srcObject = null;
      try { await video.setSinkId(''); } catch { /* applied again once playing */ }
      if (destroyed || feeds.get(id) !== feed || video.srcObject) return;
      video.srcObject = stream;
      if (retry.hidden) void play();
    }
    // On playing and track changes: route a player once it plays, and again
    // when its audio tracks changed after the sink was applied.
    function verify() {
      if (sink === undefined || video.srcObject !== stream || video.paused || video.readyState < 2) return;
      if (!started) {
        started = true;
        route();
      } else if (trusted && heard !== audioKey()) {
        trusted = false;
        route();
      }
    }
    /** @param {string} value */
    function rename(value) {
      feed.name = String(value || id);
      caption.textContent = caption.title = feed.name;
      tile.setAttribute('aria-label', feed.name);
      video.setAttribute('aria-label', feed.name);
      label(level, `Volume for ${feed.name}`);
      label(focus, `Spotlight ${feed.name}`);
      label(info, `Stream info for ${feed.name}: resolution and measured frame rate`);
      setFill(fill);
      label(pop, `Pop out ${feed.name}`);
      label(snap, `Snapshot: save this frame of ${feed.name} at full resolution to Downloads (Shift+click copies it)`);
      label(close, local ? 'Stop sharing' : `Stop watching ${feed.name}`);
      label(retry, `Play stream: ${feed.name}`);
      mix();
    }

    function status() {
      const audio = stream.getAudioTracks().some(track => track.readyState === 'live');
      const camera = stream.getVideoTracks().find(track => track.readyState === 'live');
      mute.disabled = level.disabled = !audio;
      snap.disabled = !camera;
      pop.disabled = !!link;
      percent.hidden = !audio;
      const playing = stream.active && !video.paused && video.readyState >= 2;
      tile.classList.toggle('ss-playing', playing && !link && !['paused', 'stalled'].includes(state.state));
      message.textContent = retry.hidden && playing && !camera && !link ? 'Audio only' : '';
      message.hidden = !message.textContent;
      showState();
      mix();
      spotlightChanged();
    }
    async function play() {
      if (!stream.active) return;
      try {
        await video.play();
        if (document.activeElement === retry) close.focus();
        retry.hidden = true;
      } catch (error) {
        if (!video.srcObject || (error instanceof DOMException && error.name === 'AbortError')) return;
        retry.hidden = false;
      }
      status();
    }
    const events = new AbortController();
    const options = { signal: events.signal };
    function detach() {
      events.abort();
      clearTimeout(noteTimer);
      state.stop();
      stats.destroy();
      video.pause();
      video.srcObject = null;
    }
    function ended() {
      if (!stream.active && !link) removeStream(id, 'ended');
      else status();
    }
    // The connection is gone but the tile stays, with its mix, place and
    // layout, until the host brings a new stream or removes it.
    /** @param {{phase: string, detail?: string}} next */
    function hold(next) {
      link = next;
      state.stop();
      status();
      refresh();
    }
    /** @param {MediaStreamTrack} track */
    function watch(track) {
      track.addEventListener('mute', status, options);
      track.addEventListener('unmute', status, options);
      track.addEventListener('ended', ended, options);
    }
    function syncTracks() {
      // Scripted addTrack() need not dispatch addtrack. Chromium also emits
      // active when a previously empty MediaStream gets its first live track.
      stream.getTracks().forEach(watch);
      status();
      if (video.paused && retry.hidden) play();
      verify();
    }
    stream.addEventListener('active', syncTracks, options);
    stream.addEventListener('addtrack', syncTracks, options);
    stream.addEventListener('removetrack', ended, options);
    stream.addEventListener('inactive', ended, options);
    video.addEventListener('loadedmetadata', syncTracks, options);
    video.addEventListener('resize', status, options);
    video.addEventListener('playing', verify, options);
    video.addEventListener('playing', status, options);
    video.addEventListener('waiting', status, options);
    const previousStream = old?.video.srcObject;
    // Focus stays on the same control of the new tile. After Retry there is no
    // such control: the harmless Stream info takes it, never Stop watching.
    const active = document.activeElement;
    const restore = old?.tile.contains(active) && [...active.classList].find(name => name.startsWith('ss-'));
    showInfo(Boolean(old?.info()));
    fill = Boolean(old?.fill());
    if (old) {
      old.detach();
      old.tile.replaceWith(tile);
    } else wall.append(tile);
    feeds.set(id, feed);
    canvas.attach(id, tile);
    // Bind first; route() gates now and applies the sink once playing.
    video.srcObject = stream;
    route();
    rename(name);
    refresh();
    syncTracks();
    if (restore) {
      const same = tile.querySelector(`button.${restore}, input.${restore}`);
      (same && !same.hidden && !same.disabled ? same : info).focus();
    }
    if (old) onTeardown?.(id, 'replaced', previousStream);
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    clearInterval(duckTimer);
    duckTimer = 0;
    chooser.close();
    layoutMenu?.remove();
    unroute?.();
    observer.disconnect();
    root.remove();
    for (const id of feeds.keys()) removeStream(id, 'destroyed');
    canvas.destroy();
    spotlightChanged();
    spotlightListeners.clear();
  }

  const unroute = output?.subscribe(id => {
    sink = id;
    for (const feed of feeds.values()) void feed.route();
  });
  refresh();
  for (const stream of streams) addStream(stream);
  // A host's spotlight sync never overrides a canvas the viewer arranged here
  // (pop-outs keep their own canvas); null still leaves a spotlight.
  /** @param {StreamId | null} [id] */
  function hostSpotlight(id = null) {
    if (layout === 'canvas' && spotlightId === null && id !== null) return;
    setSpotlight(id);
  }
  /** Keep a feed whose connection ended on the wall. @param {StreamId} id @param {{phase: string, detail?: string}} link */
  function hold(id, link) { feeds.get(id)?.hold(link); }
  /** The viewer is pointing at this tile or on one of its controls. @param {StreamId} id */
  function busy(id) {
    const tile = feeds.get(id)?.tile;
    return !!tile && (tile.matches(':hover') || tile.contains(document.activeElement));
  }
  return { addStream, removeStream, hold, busy, setSpotlight: hostSpotlight, setDeaf, duck: setDucking, selection: () => selectionFor(), destroy,
    spotlightTrack, onSpotlightChange };
}

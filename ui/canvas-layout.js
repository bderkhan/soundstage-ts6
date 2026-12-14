// Freeform canvas for the theater: per-stream rects in normalized wall
// coordinates (0..1), pointer move and 8-way resize with magnetic snapping,
// z-order for picture-in-picture overlaps, keyboard nudges, and drag-to-reorder
// in grid. Layout only: it never touches media elements, tracks or peers.
// Every listener is scoped to a per-tile or per-gesture AbortController.

/** @typedef {string | number} StreamId */
/** @typedef {{x: number, y: number, w: number, h: number}} Rect */

export const HANDLES = /** @type {const} */ (['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw']);
const SNAP = 8;   // px: magnetic pull towards wall and neighbour edges (Shift skips)
const SLOP = 4;   // px a press must travel before it becomes a move or reorder
const STEP = 10;  // px per arrow key
const ARRANGE_MS = 260;
const CONTROLS = 'button, input, select, textarea, a[href], label, [contenteditable], .ss-grip';

const clamp = (value, low, high) => Math.min(Math.max(value, low), Math.max(low, high));
const overlap = (a, b) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x))
  * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

/**
 * @param {HTMLElement} wall positioned container the tiles live in
 * @param {{onReorder?: (from: StreamId, to: StreamId) => void,
 *   minimum?: (tile: HTMLElement) => {w: number, h: number}}} [options]
 */
export function createCanvasLayout(wall, { onReorder, minimum } = {}) {
  /** @type {Map<StreamId, {tile: HTMLElement, grips: HTMLElement[], events: AbortController}>} */
  const tiles = new Map();
  /** @type {Map<StreamId, Rect>} */
  const rects = new Map();
  /** @type {StreamId[]} bottom to top */
  let stack = [];
  /** @type {'grid' | 'canvas' | 'off'} */
  let mode = 'grid';
  let gesture = null;
  let arranging = 0;
  let destroyed = false;
  let quiet = false;
  let quietAt = 0;

  const guides = document.createElement('div');
  guides.className = 'ss-guides';
  guides.setAttribute('aria-hidden', 'true');
  guides.hidden = true;
  const guideX = document.createElement('div');
  guideX.className = 'ss-guide ss-guide-x';
  const guideY = document.createElement('div');
  guideY.className = 'ss-guide ss-guide-y';
  guides.append(guideX, guideY);
  wall.prepend(guides);

  const bounds = () => ({ W: wall.clientWidth, H: wall.clientHeight });
  // Usable minimum: the HUD and title keep their row; compact walls scale down.
  function limits(id, { W, H }) {
    const tile = tiles.get(id)?.tile;
    const base = (tile && minimum?.(tile)) || { w: 200, h: 130 };
    return {
      w: Math.min(W, Math.min(base.w, Math.max(W * 0.45, 150))),
      h: Math.min(H, Math.min(base.h, Math.max(H * 0.45, 100))),
      base,
    };
  }
  /** Normalized rect to whole wall pixels, clamped inside the wall. @returns {Rect} */
  function toPixels(id, rect, b) {
    const min = limits(id, b);
    const w = Math.round(clamp(rect.w * b.W, min.w, b.W));
    const h = Math.round(clamp(rect.h * b.H, min.h, b.H));
    return {
      x: Math.round(clamp(rect.x * b.W, 0, b.W - w)),
      y: Math.round(clamp(rect.y * b.H, 0, b.H - h)),
      w, h,
    };
  }
  const normalize = (p, { W, H }) => ({ x: p.x / W, y: p.y / H, w: p.w / W, h: p.h / H });

  /** @param {HTMLElement} tile @param {Rect} p @param {{w: number}} [base] usable minimum */
  function paint(tile, p, base) {
    tile.style.transform = `translate3d(${p.x}px, ${p.y}px, 0)`;
    tile.style.width = `${p.w}px`;
    tile.style.height = `${p.h}px`;
    // Without room for a readable title beside the controls, the title takes
    // its own row above them.
    if (base) tile.classList.toggle('ss-stacked', p.w < base.w + 96);
  }
  function restack() {
    if (mode !== 'canvas') return;
    stack.forEach((id, index) => {
      const entry = tiles.get(id);
      if (entry) entry.tile.style.zIndex = String(index + 1);
    });
  }
  function render() {
    if (mode !== 'canvas' || destroyed) return;
    const b = bounds();
    if (!b.W || !b.H) return;
    // Measure everything first, then write, so one render costs one layout.
    const plan = [];
    for (const [id, { tile }] of tiles) {
      if (gesture?.started && gesture.id === id) continue;
      if (!rects.has(id)) rects.set(id, normalize(freeSlot(id, b), b));
      plan.push([id, tile, toPixels(id, rects.get(id), b), limits(id, b).base]);
    }
    for (const [, tile, p, base] of plan) paint(tile, p, base);
    rescue(new Map(plan.map(([id, , p]) => [id, p])));
    restack();
  }
  // No stream is ever lost: a tile that minimum sizes or a smaller wall left
  // (almost) entirely under higher tiles comes to the front.
  /** @param {Map<StreamId, Rect>} boxes */
  function rescue(boxes) {
    for (let pass = 0; pass < stack.length; pass++) {
      const index = stack.findIndex((id, i) => boxes.has(id) && uncovered(boxes.get(id), stack.slice(i + 1).map(other => boxes.get(other)).filter(Boolean)) < 0.1);
      if (index < 0 || index === stack.length - 1) return;
      stack = [...stack.slice(0, index), ...stack.slice(index + 1), stack[index]];
    }
  }
  /** Share of an 8x8 sample grid over `p` that no rect in `above` covers. */
  function uncovered(p, above) {
    let open = 0;
    for (let i = 0; i < 8; i++) {
      for (let j = 0; j < 8; j++) {
        const x = p.x + p.w * (i + 0.5) / 8, y = p.y + p.h * (j + 0.5) / 8;
        if (!above.some(q => x >= q.x && x <= q.x + q.w && y >= q.y && y <= q.y + q.h)) open++;
      }
    }
    return open / 64;
  }

  // A tidy grid of 16:9 pictures plus HUD, centred like the grid layout.
  // toPixels() never paints a tile below its usable minimum, so only grids
  // whose cells hold every tile's minimum are considered; on a compact wall
  // that means fewer columns (e.g. 2+1) rather than colliding tiles.
  function balanced(count, b) {
    const gap = b.W < 540 ? 6 : 10;
    const first = tiles.values().next().value?.tile.querySelector('.ss-hud');
    const hud = first?.offsetHeight || 42;
    let minW = 1, minH = 1;
    for (const id of tiles.keys()) {
      const min = limits(id, b);
      minW = Math.max(minW, Math.ceil(min.w));
      minH = Math.max(minH, Math.ceil(min.h));
    }
    const maxColumns = Math.max(1, Math.min(count, Math.floor((b.W + gap) / (minW + gap))));
    const maxRows = Math.max(1, Math.floor((b.H + gap) / (minH + gap)));
    // Without any grid that fits, the fewest rows overlap least.
    let best = { size: -1, columns: maxColumns };
    for (let columns = 1; columns <= maxColumns; columns++) {
      const rows = Math.ceil(count / columns);
      if (rows > maxRows) continue;
      const cell = (b.W - (columns - 1) * gap) / columns;
      const height = (b.H - (rows - 1) * gap) / rows - hud;
      const size = Math.min(cell, height * 16 / 9);
      if (size > best.size) best = { size, columns };
    }
    const { columns } = best;
    const rows = Math.ceil(count / columns);
    const cellW = (b.W - (columns - 1) * gap) / columns;
    const cellH = (b.H - (rows - 1) * gap) / rows;
    const w = Math.max(1, Math.floor(Math.min(cellW, Math.max(minW, best.size))));
    const h = Math.max(1, Math.floor(Math.min(cellH, Math.max(minH, w * 9 / 16 + hud))));
    const top = (b.H - (rows * h + (rows - 1) * gap)) / 2;
    const slots = [];
    for (let row = 0; row < rows; row++) {
      const inRow = Math.min(columns, count - row * columns);
      const left = (b.W - (inRow * w + (inRow - 1) * gap)) / 2;
      for (let column = 0; column < inRow; column++) {
        slots.push({ x: Math.round(left + column * (w + gap)), y: Math.round(top + row * (h + gap)), w, h });
      }
    }
    return slots;
  }
  // A newcomer takes the balanced slot that covers the least of the others;
  // when every slot is taken it cascades from the top-left instead.
  function freeSlot(id, b) {
    const placed = [...rects].filter(([other]) => other !== id && tiles.has(other))
      .map(([other, rect]) => toPixels(other, rect, b));
    let best = null;
    for (const slot of balanced(Math.max(1, tiles.size), b)) {
      const covered = placed.reduce((sum, p) => sum + overlap(slot, p), 0) / (slot.w * slot.h);
      if (!best || covered < best.covered) best = { slot, covered };
    }
    if (best && best.covered < 0.1) return best.slot;
    const min = limits(id, b);
    const w = Math.round(clamp(b.W * 0.42, min.w, b.W));
    const h = Math.round(clamp(w * 9 / 16 + 42, min.h, b.H));
    const k = placed.length;
    return {
      x: Math.round((16 + 28 * k) % Math.max(1, b.W - w)),
      y: Math.round((16 + 28 * k) % Math.max(1, b.H - h)),
      w, h,
    };
  }

  function front(id) {
    if (stack.at(-1) === id || !tiles.has(id)) return;
    stack = [...stack.filter(other => other !== id), id];
    restack();
  }
  function back(id) {
    if (stack[0] === id || !tiles.has(id)) return;
    stack = [id, ...stack.filter(other => other !== id)];
    restack();
  }

  // Magnetic snapping: the closest candidate line within SNAP px wins.
  // Edges snap to the wall and neighbour edges, centres to the wall centre and
  // neighbour centres.
  function lines(id, b) {
    const xs = [0, b.W], ys = [0, b.H], cx = [b.W / 2], cy = [b.H / 2];
    for (const [other, rect] of rects) {
      if (other === id || !tiles.has(other)) continue;
      const p = toPixels(other, rect, b);
      xs.push(p.x, p.x + p.w);
      ys.push(p.y, p.y + p.h);
      cx.push(p.x + p.w / 2);
      cy.push(p.y + p.h / 2);
    }
    return { xs, ys, cx, cy };
  }
  /** @param {[number[], number[]][]} pairs moving positions with their targets */
  function pull(...pairs) {
    let best = null;
    for (const [edges, targets] of pairs) {
      for (const edge of edges) {
        for (const target of targets) {
          const d = target - edge;
          if (Math.abs(d) <= SNAP && (!best || Math.abs(d) < Math.abs(best.d))) best = { d, at: target };
        }
      }
    }
    return best;
  }
  function showGuides(x, y) {
    guideX.hidden = x === null;
    guideY.hidden = y === null;
    if (x !== null) guideX.style.transform = `translateX(${x}px)`;
    if (y !== null) guideY.style.transform = `translateY(${y}px)`;
  }

  function nextRect(g) {
    const b = bounds();
    const min = limits(g.id, b);
    const s = g.start;
    // Shift places freely: no snapping at all.
    const { xs, ys, cx, cy } = g.shift ? { xs: [], ys: [], cx: [], cy: [] } : lines(g.id, b);
    let gx = null, gy = null;
    if (g.kind === 'move') {
      let x = clamp(s.x + g.dx, 0, b.W - s.w);
      let y = clamp(s.y + g.dy, 0, b.H - s.h);
      const sx = pull([[x, x + s.w], xs], [[x + s.w / 2], cx]);
      const sy = pull([[y, y + s.h], ys], [[y + s.h / 2], cy]);
      if (sx) { x = clamp(x + sx.d, 0, b.W - s.w); gx = sx.at; }
      if (sy) { y = clamp(y + sy.d, 0, b.H - s.h); gy = sy.at; }
      return { rect: { x: Math.round(x), y: Math.round(y), w: s.w, h: s.h }, gx, gy, base: min.base };
    }
    let left = s.x, right = s.x + s.w, top = s.y, bottom = s.y + s.h;
    const dir = g.dir;
    if (dir.includes('w')) {
      left = clamp(s.x + g.dx, 0, right - min.w);
      const p = pull([[left], xs]);
      if (p && left + p.d <= right - min.w) { left += p.d; gx = p.at; }
    }
    if (dir.includes('e')) {
      right = clamp(s.x + s.w + g.dx, left + min.w, b.W);
      const p = pull([[right], xs]);
      if (p && right + p.d >= left + min.w) { right += p.d; gx = p.at; }
    }
    if (dir.includes('n')) {
      top = clamp(s.y + g.dy, 0, bottom - min.h);
      const p = pull([[top], ys]);
      if (p && top + p.d <= bottom - min.h) { top += p.d; gy = p.at; }
    }
    if (dir.includes('s')) {
      bottom = clamp(s.y + s.h + g.dy, top + min.h, b.H);
      const p = pull([[bottom], ys]);
      if (p && bottom + p.d >= top + min.h) { bottom += p.d; gy = p.at; }
    }
    const rect = { x: Math.round(left), y: Math.round(top), w: Math.round(right - left), h: Math.round(bottom - top) };
    return { rect, gx, gy, base: min.base };
  }

  // One frame per pointer burst keeps dragging at display rate.
  const tick = () => { if (gesture) frame(gesture); };
  function frame(g) {
    g.raf = 0;
    if (g.kind === 'reorder') {
      // The lifted tile shrinks towards the pointer so the drop target shows.
      g.entry.tile.style.transform = `translate3d(${g.dx}px, ${g.dy}px, 0) scale(.55)`;
      const under = document.elementsFromPoint(g.cx, g.cy)
        .map(node => node.closest?.('.ss-tile'))
        .find(tile => tile && tile !== g.entry.tile && [...tiles.values()].some(entry => entry.tile === tile));
      const target = under ? [...tiles].find(([, entry]) => entry.tile === under)?.[0] : undefined;
      if (target !== g.target) {
        if (g.target !== undefined) tiles.get(g.target)?.tile.classList.remove('ss-drop-target');
        g.target = target;
        if (target !== undefined) tiles.get(target).tile.classList.add('ss-drop-target');
      }
      return;
    }
    const { rect, gx, gy, base } = nextRect(g);
    g.last = rect;
    paint(g.entry.tile, rect, base);
    showGuides(gx, gy);
  }

  function begin(g) {
    g.started = true;
    const { tile } = g.entry;
    if (g.kind === 'reorder') {
      const box = tile.getBoundingClientRect();
      tile.style.transformOrigin = `${g.x0 - box.left}px ${g.y0 - box.top}px`;
    }
    tile.classList.add(g.kind === 'reorder' ? 'ss-lifted' : g.kind === 'move' ? 'ss-moving' : 'ss-resizing');
    g.grip?.classList.add('ss-active');
    wall.classList.add('ss-gesture', `ss-gesture-${g.kind === 'resize' ? g.dir : g.kind}`);
    if (g.kind !== 'reorder') guides.hidden = false;
  }
  function finish(g, commit) {
    if (gesture !== g) return;
    if (g.raf) cancelAnimationFrame(g.raf);
    // Apply the last pointer position before committing it.
    if (commit && g.started && (g.raf || (!g.last && g.kind !== 'reorder'))) frame(g);
    g.raf = 0;
    gesture = null;
    g.events.abort();
    if (g.started) {
      quiet = true;
      quietAt = performance.now();
    }
    const { tile } = g.entry;
    tile.classList.remove('ss-lifted', 'ss-moving', 'ss-resizing');
    g.grip?.classList.remove('ss-active');
    wall.classList.remove('ss-gesture', `ss-gesture-${g.kind === 'resize' ? g.dir : g.kind}`);
    guides.hidden = true;
    showGuides(null, null);
    try {
      if (g.capture.hasPointerCapture(g.pointer)) g.capture.releasePointerCapture(g.pointer);
    } catch { /* already released */ }
    if (g.kind === 'reorder') {
      tile.style.transform = tile.style.transformOrigin = '';
      if (g.target !== undefined) tiles.get(g.target)?.tile.classList.remove('ss-drop-target');
      if (commit && g.started && g.target !== undefined && tiles.has(g.target)) onReorder?.(g.id, g.target);
      return;
    }
    if (!g.started) return;
    if (commit) {
      const b = bounds();
      if (b.W && b.H && g.last) rects.set(g.id, normalize(g.last, b));
    }
    render();
  }

  /** @param {StreamId} id @param {PointerEvent} event @param {string | null} dir */
  function press(id, event, dir) {
    const entry = tiles.get(id);
    quiet = false;
    if (!entry || mode === 'off' || destroyed) return;
    if (mode === 'canvas') front(id);
    if (gesture || event.button !== 0 || !event.isPrimary) return;
    const target = /** @type {Element} */ (event.target);
    if (!dir && target.closest(CONTROLS)) return;
    if (mode === 'grid' && (dir || tiles.size < 2)) return;
    const kind = dir ? 'resize' : mode === 'canvas' ? 'move' : 'reorder';
    const b = bounds();
    if (kind !== 'reorder' && (!b.W || !b.H)) return;
    const capture = dir ? /** @type {HTMLElement} */ (event.currentTarget) : entry.tile;
    // A grip press never moves focus or selects text; a picture press still
    // focuses the tile so the keyboard can take over.
    if (dir) event.preventDefault();
    const events = new AbortController();
    const g = {
      id, entry, kind, dir, capture, grip: dir ? capture : null, events,
      pointer: event.pointerId, x0: event.clientX, y0: event.clientY, cx: event.clientX, cy: event.clientY,
      dx: 0, dy: 0, shift: event.shiftKey, started: false, raf: 0, last: null, target: undefined,
      start: kind === 'reorder' ? null : toPixels(id, rects.get(id) ?? normalize(freeSlot(id, b), b), b),
    };
    gesture = g;
    try { capture.setPointerCapture(event.pointerId); } catch { /* pointer already gone */ }
    const on = { signal: events.signal };
    capture.addEventListener('pointermove', move => {
      if (move.pointerId !== g.pointer) return;
      g.cx = move.clientX;
      g.cy = move.clientY;
      g.dx = move.clientX - g.x0;
      g.dy = move.clientY - g.y0;
      g.shift = move.shiftKey;
      if (!g.started) {
        if (kind !== 'resize' && Math.hypot(g.dx, g.dy) < SLOP) return;
        begin(g);
      }
      if (!g.raf) g.raf = requestAnimationFrame(tick);
    }, on);
    capture.addEventListener('pointerup', up => { if (up.pointerId === g.pointer) finish(g, true); }, on);
    capture.addEventListener('pointercancel', () => finish(g, false), on);
    capture.addEventListener('lostpointercapture', () => finish(g, g.started && g.kind !== 'reorder'), on);
    // Escape cancels the gesture before any other Escape handling.
    window.addEventListener('keydown', key => {
      if (key.key === 'Escape') {
        key.preventDefault();
        key.stopImmediatePropagation();
        finish(g, false);
      } else if (key.key === 'Shift' && g.started) {
        g.shift = true;
        if (!g.raf) g.raf = requestAnimationFrame(tick);
      }
    }, { ...on, capture: true });
    window.addEventListener('blur', () => finish(g, false), on);
  }

  /** @param {StreamId} id @param {KeyboardEvent} event */
  function keys(id, event) {
    const entry = tiles.get(id);
    if (mode !== 'canvas' || !entry || event.target !== entry.tile || gesture) return;
    if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
    if (event.key === 'PageUp') front(id);
    else if (event.key === 'PageDown') back(id);
    else {
      const arrow = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
      if (!arrow) return;
      const b = bounds();
      if (!b.W || !b.H) return;
      const p = toPixels(id, rects.get(id) ?? normalize(freeSlot(id, b), b), b);
      const min = limits(id, b);
      if (event.shiftKey) {
        p.w = clamp(p.w + arrow[0] * STEP, min.w, b.W - p.x);
        p.h = clamp(p.h + arrow[1] * STEP, min.h, b.H - p.y);
      } else {
        p.x = clamp(p.x + arrow[0] * STEP, 0, b.W - p.w);
        p.y = clamp(p.y + arrow[1] * STEP, 0, b.H - p.h);
      }
      rects.set(id, normalize(p, b));
      front(id);
      paint(entry.tile, p, min.base);
    }
    event.preventDefault();
    event.stopPropagation();
  }

  function decorate(tile, on) {
    if (on) {
      tile.tabIndex = 0;
      tile.setAttribute('aria-description', 'Drag to move, drag an edge or corner to resize. Arrow keys move, Shift+Arrow keys resize, Page Up or Page Down change stacking.');
    } else {
      tile.removeAttribute('tabindex');
      tile.removeAttribute('aria-description');
      tile.classList.remove('ss-stacked');
      tile.style.transform = tile.style.width = tile.style.height = tile.style.zIndex = '';
    }
  }

  /** Track a tile; a same-ID replacement keeps its rect and stacking. */
  function attach(id, tile) {
    const old = tiles.get(id);
    if (old) {
      if (gesture?.id === id) finish(gesture, false);
      old.events.abort();
      old.grips.forEach(grip => grip.remove());
    }
    const events = new AbortController();
    const on = { signal: events.signal };
    const grips = HANDLES.map(dir => {
      const grip = document.createElement('div');
      grip.className = `ss-grip ss-grip-${dir}`;
      grip.dataset.dir = dir;
      grip.setAttribute('aria-hidden', 'true');
      grip.addEventListener('pointerdown', event => {
        event.stopPropagation();
        press(id, event, dir);
      }, on);
      return grip;
    });
    tile.append(...grips);
    tile.addEventListener('pointerdown', event => press(id, event, null), on);
    tile.addEventListener('keydown', event => keys(id, event), on);
    tile.addEventListener('focusin', () => { if (mode === 'canvas') front(id); }, on);
    // Native drag of the picture would steal the pointer from a move.
    tile.addEventListener('dragstart', event => event.preventDefault(), on);
    // The click that ends a drag never reaches anything inside the tile. Any
    // new press clears this, and keyboard clicks (detail 0) are never held.
    tile.addEventListener('click', event => {
      if (!quiet || !event.detail) return;
      quiet = false;
      if (performance.now() - quietAt > 1000) return;
      event.stopPropagation();
      event.preventDefault();
    }, { ...on, capture: true });
    tiles.set(id, { tile, grips, events });
    if (!stack.includes(id)) stack.push(id);
    if (mode === 'canvas') {
      decorate(tile, true);
      render();
    }
  }

  function remove(id) {
    const entry = tiles.get(id);
    if (!entry) return;
    if (gesture?.id === id || gesture?.target === id) finish(gesture, false);
    entry.events.abort();
    entry.grips.forEach(grip => grip.remove());
    decorate(entry.tile, false);
    entry.tile.classList.remove('ss-drop-target');
    tiles.delete(id);
    rects.delete(id);
    stack = stack.filter(other => other !== id);
  }

  /**
   * Switch to canvas. `seen` holds each tile's on-screen box from just before
   * the switch: unplaced tiles start where they were, so nothing jumps; a tile
   * that was mostly out of view takes a free balanced slot instead.
   * @param {Map<StreamId, DOMRect>} [seen]
   */
  function enter(seen) {
    if (gesture) finish(gesture, false);
    mode = 'canvas';
    const b = bounds();
    const origin = wall.getBoundingClientRect();
    const later = [];
    const seeded = new Map();
    for (const [id, { tile }] of tiles) {
      decorate(tile, true);
      if (rects.has(id) || !b.W || !b.H) continue;
      const box = seen?.get(id);
      const area = box ? box.width * box.height : 0;
      const shown = area && overlap(
        { x: box.left, y: box.top, w: box.width, h: box.height },
        { x: origin.left, y: origin.top, w: origin.width, h: origin.height }) / area;
      if (shown >= 0.5) {
        seeded.set(id, normalize({ x: box.left - origin.left, y: box.top - origin.top, w: box.width, h: box.height }, b));
      } else later.push(id);
    }
    // Grid and spotlight never overlap; if clamping into the wall would make
    // seeded tiles cover each other (a scrolled grid), start balanced instead.
    const boxes = [...seeded].map(([id, rect]) => toPixels(id, rect, b));
    const collide = boxes.some((p, i) => boxes.slice(i + 1).some(q => overlap(p, q) > 0.02 * Math.min(p.w * p.h, q.w * q.h)));
    const ids = [...tiles.keys()].filter(id => !rects.has(id));
    if (collide && ids.length === tiles.size) {
      balanced(ids.length, b).forEach((slot, index) => rects.set(ids[index], normalize(slot, b)));
    } else if (collide) {
      for (const id of ids) rects.set(id, normalize(freeSlot(id, b), b));
    } else {
      for (const [id, rect] of seeded) rects.set(id, rect);
      for (const id of later) rects.set(id, normalize(freeSlot(id, b), b));
    }
    render();
  }
  /** @param {'grid' | 'off'} next 'off' while a spotlight owns the stage */
  function leave(next) {
    if (gesture) finish(gesture, false);
    mode = next;
    stopArranging();
    for (const { tile } of tiles.values()) decorate(tile, false);
  }
  function setMode(next) {
    if (next === mode) return;
    if (next === 'canvas') enter();
    else leave(next);
  }

  function stopArranging() {
    clearTimeout(arranging);
    arranging = 0;
    wall.classList.remove('ss-arranging');
  }
  /** Snap every tile back to a balanced grid in the given order. @param {StreamId[]} order */
  function arrange(order = [...tiles.keys()]) {
    if (mode !== 'canvas') return;
    if (gesture) finish(gesture, false);
    const b = bounds();
    if (!b.W || !b.H) return;
    const ids = order.filter(id => tiles.has(id));
    const slots = balanced(ids.length, b);
    ids.forEach((id, index) => rects.set(id, normalize(slots[index], b)));
    stack = [...ids];
    stopArranging();
    wall.classList.add('ss-arranging');
    arranging = setTimeout(stopArranging, ARRANGE_MS);
    render();
  }

  function destroy() {
    if (destroyed) return;
    if (gesture) finish(gesture, false);
    destroyed = true;
    stopArranging();
    for (const id of [...tiles.keys()]) remove(id);
    guides.remove();
  }

  return {
    attach, remove, render, arrange, setMode, enter, leave, destroy, front,
    get mode() { return mode; },
    get active() { return gesture?.started ? gesture.kind : null; },
    /** Normalized rects as stored (render clamps them). */
    rects: () => new Map([...rects].map(([id, rect]) => [id, { ...rect }])),
  };
}

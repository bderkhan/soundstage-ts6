// Stream quality presets: what the share dialog offers, how a choice is
// stored, and how it maps to capture constraints and sender encoding hints.
// Constraints only cap (max/ideal), never require (min/exact): a preset can
// lower resolution or frame rate but never upscale or reject a source.
export const presetKey = 'soundstage.streamPreset.v1'

export const resolutions = [
  { value: '1080p', label: '1080p', width: 1920, height: 1080 },
  { value: '1440p', label: '1440p', width: 2560, height: 1440 },
  { value: '4k', label: '4K', width: 3840, height: 2160 }
]
export const frameRates = [15, 30, 60]
export const modes = [
  { value: 'balanced', label: 'Balanced', degradation: 'balanced', hint: '' },
  { value: 'motion', label: 'Smooth motion', degradation: 'maintain-framerate', hint: 'motion' },
  { value: 'text', label: 'Sharp text', degradation: 'maintain-resolution', hint: 'text' }
]
// Bitrate tier: scales the video ceiling and the stream audio bitrate.
export const qualities = [
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' }
]
export const defaultPreset = Object.freeze({ resolution: '1080p', fps: 30, mode: 'balanced', quality: 'medium' })

// Targets at the 60 fps ceiling: [video bps, stereo Opus bps]. High keeps
// full studio audio (256 kbps) at every resolution.
const tiers = {
  '1080p': { low: [2500000, 96000], medium: [5000000, 128000], high: [10000000, 256000] },
  '1440p': { low: [4000000, 112000], medium: [8000000, 160000], high: [14000000, 256000] },
  '4k': { low: [6000000, 128000], medium: [12000000, 192000], high: [20000000, 256000] }
}
// Lower frame rates need fewer bits per second for the same picture.
const fpsScale = { 15: 0.55, 30: 0.78, 60: 1 }
// Floors keep screen text legible at low frame rates (and High crisp).
const floors = { low: 2000000, medium: 2000000, high: { '1080p': 10000000, '1440p': 10000000, '4k': 15000000 } }
// Sender ceiling: 4K High (20 Mbps) with headroom.
export const MAX_VIDEO_BITRATE = 22000000

// Stored values from earlier versions: 720p becomes 1080p and Source 4K.
const renamed = { resolution: { '720p': '1080p', source: '4k' } }
const valid = {
  resolution: value => resolutions.some(r => r.value === value),
  fps: value => frameRates.includes(value),
  mode: value => modes.some(m => m.value === value),
  quality: value => qualities.some(q => q.value === value)
}
// Each field falls back on its own; anything unreadable yields the default.
export function normalize(value) {
  const preset = { ...defaultPreset }
  if (value && typeof value === 'object') {
    for (const field of Object.keys(valid)) {
      const stored = Object.hasOwn(renamed[field] ?? {}, value[field]) ? renamed[field][value[field]] : value[field]
      if (valid[field](stored)) preset[field] = stored
    }
  }
  return preset
}
export function loadPreset() {
  try { return normalize(JSON.parse(localStorage.getItem(presetKey))) } catch { return { ...defaultPreset } }
}
export function savePreset(preset) {
  const value = normalize(preset)
  try { localStorage.setItem(presetKey, JSON.stringify(value)) } catch { /* storage unavailable: keep for this share only */ }
  return value
}

const limits = preset => resolutions.find(r => r.value === preset.resolution)
const mode = preset => modes.find(m => m.value === preset.mode)

// Video constraints for getDisplayMedia/getUserMedia and applyConstraints.
// Width and height are both upper bounds, so the source's aspect ratio is
// kept and a smaller source is never scaled up.
export function videoConstraints(preset) {
  const { width, height } = limits(preset)
  return { frameRate: { ideal: preset.fps, max: preset.fps }, width: { max: width }, height: { max: height } }
}

// Apply the preset to a live capture track in place: same track, so a
// confirmed preview and its grant stay valid. A rejected constraint leaves
// the track as it was; the result reports what the track actually delivers.
export async function applyPreset(track, preset) {
  try { track.contentHint = mode(preset).hint } catch { /* read-only on some platforms */ }
  let applied = true
  try { await track.applyConstraints(videoConstraints(preset)) } catch { applied = false }
  const { width, height, frameRate } = track.getSettings()
  return { applied, width, height, frameRate }
}

const round = bps => Math.round(bps / 50000) * 50000
// Video ceiling for a resolution tier at the preset's frame rate and quality.
function tierBitrate(resolution, { fps, quality }) {
  const floor = quality === 'high' ? floors.high[resolution] : floors[quality]
  return Math.min(MAX_VIDEO_BITRATE, Math.max(floor, round(tiers[resolution][quality][0] * fpsScale[fps])))
}
// What the preset aims for (its own resolution tier): the dialog's summary.
export function targets(preset) {
  const p = normalize(preset)
  return { video: tierBitrate(p.resolution, p), audio: tiers[p.resolution][p.quality][1] }
}

// Encoder bitrate ceiling for the size the track delivers. The tier is the
// preset's, or a lower one when the capture is smaller (a 720p camera under
// 4K uses the 1080p row): a ceiling sized to what is actually sent. Size
// comes from the live track, capped by the preset: before its first frame a
// window capture can report the whole screen's size.
export function maxBitrate(preset, { width, height } = {}) {
  const p = normalize(preset), cap = limits(p)
  let tier = p.resolution
  if (width > 0 && height > 0) {
    // Capture scales down keeping the aspect ratio, never up.
    const scale = Math.min(1, cap.width / width, cap.height / height)
    const pixels = width * height * scale * scale
    const fits = resolutions.find(r => pixels <= r.width * r.height)?.value ?? '4k'
    if (resolutions.findIndex(r => r.value === fits) < resolutions.findIndex(r => r.value === tier)) tier = fits
  }
  return tierBitrate(tier, p)
}

// Stream audio (system sound) bitrate: the tier's full target at any frame
// rate, never starved by video.
export function audioBitrate(preset) {
  return targets(preset).audio
}

const mbps = bps => `${Number((bps / 1e6).toFixed(2))} Mbps`
// "4K · 60 fps · High — up to 20 Mbps video · 256 kbps stereo audio"
export function describe(preset) {
  const p = normalize(preset), { video, audio } = targets(p)
  const quality = qualities.find(q => q.value === p.quality).label
  return `${limits(p).label} · ${p.fps} fps · ${quality} — up to ${mbps(video)} video · ${audio / 1000} kbps stereo audio`
}

// Sender hints for RTCRtpSender.setParameters (see ui/streams.js). The
// video bitrate is computed per viewer from the track's delivered size then.
export function encoding(preset) {
  return {
    bitrate: settings => maxBitrate(preset, settings),
    audioMaxBitrate: audioBitrate(preset),
    maxFramerate: preset.fps,
    degradationPreference: mode(preset).degradation
  }
}

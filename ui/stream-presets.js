// Stream quality presets: what the share dialog offers, how a choice is
// stored, and how it maps to capture constraints and sender encoding hints.
// Constraints only cap (max/ideal), never require (min/exact): a preset can
// lower resolution or frame rate but never upscale or reject a source.
export const presetKey = 'soundstage.streamPreset.v1'

export const resolutions = [
  { value: '720p', label: '720p', width: 1280, height: 720 },
  { value: '1080p', label: '1080p', width: 1920, height: 1080 },
  { value: 'source', label: 'Source' }
]
export const frameRates = [15, 30, 60]
export const modes = [
  { value: 'balanced', label: 'Balanced', degradation: 'balanced', hint: '' },
  { value: 'motion', label: 'Smooth motion', degradation: 'maintain-framerate', hint: 'motion' },
  { value: 'text', label: 'Sharp text', degradation: 'maintain-resolution', hint: 'text' }
]
export const defaultPreset = Object.freeze({ resolution: '1080p', fps: 30, mode: 'balanced' })

const valid = {
  resolution: value => resolutions.some(r => r.value === value),
  fps: value => frameRates.includes(value),
  mode: value => modes.some(m => m.value === value)
}
// Each field falls back on its own; anything unreadable yields the default.
export function normalize(value) {
  const preset = { ...defaultPreset }
  if (value && typeof value === 'object') {
    for (const field of Object.keys(valid)) if (valid[field](value[field])) preset[field] = value[field]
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
// kept and a smaller source is never scaled up. Source leaves size uncapped.
export function videoConstraints(preset) {
  const { width, height } = limits(preset)
  const video = { frameRate: { ideal: preset.fps, max: preset.fps } }
  if (width) Object.assign(video, { width: { max: width }, height: { max: height } })
  return video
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

// Encoder bitrate ceiling scaled by delivered pixels and frame rate, anchored
// at 4 Mbps for 1080p30 (VP8/H.264 screen content); 720p15 ≈ 1.35 Mbps.
// Size comes from the live track, capped by the preset: before its first
// frame a window capture can report the whole screen's size.
const anchor = { 15: 2500000, 30: 4000000, 60: 6000000 }
export function maxBitrate(preset, { width, height } = {}) {
  const cap = limits(preset).width ? limits(preset) : { width: Infinity, height: Infinity }
  const known = width > 0 && height > 0
  // Capture scales down keeping the aspect ratio, never up.
  const scale = known ? Math.min(1, cap.width / width, cap.height / height) : 1
  const pixels = known ? width * height * scale * scale :
    cap.width < Infinity ? cap.width * cap.height : 1920 * 1080
  const bitrate = anchor[preset.fps] * (pixels / (1920 * 1080)) ** 0.75
  return Math.min(16000000, Math.max(500000, Math.round(bitrate / 50000) * 50000))
}

// Sender hints for RTCRtpSender.setParameters (see ui/streams.js). The
// bitrate is computed per viewer from the track's delivered size then.
export function encoding(preset) {
  return { bitrate: settings => maxBitrate(preset, settings), maxFramerate: preset.fps, degradationPreference: mode(preset).degradation }
}

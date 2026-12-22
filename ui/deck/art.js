// Pictures for squares: re-made in a worker (art-worker.js), and waveforms.
// remake({bytes,type}) -> {value:{anim?,still,animated,shortened,fit}} | {error}
export async function remake(){ return {error:'Unavailable'} }
// An element showing 22 bars on the square's colour.
export function waveform(peaks){ const n=document.createElement('span'); n.className='sd-wave'; return n }
export const PRESETS=[]

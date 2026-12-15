// AudioWorklet scope only, imported BEFORE the vendored signalsmith-stretch
// module (stretch-worklet.js): its registerProcessor call is captured here so
// the corrected subclass (stretch-processor.js) registers under its name.
let captured=null
const real=globalThis.registerProcessor
globalThis.registerProcessor=(name,cls)=>{ if(name==='signalsmith-stretch') captured=cls; else real.call(globalThis,name,cls) }
export const capturedProcessor=()=>captured
export function registerFixed(name,cls){ globalThis.registerProcessor=real; real.call(globalThis,name,cls) }

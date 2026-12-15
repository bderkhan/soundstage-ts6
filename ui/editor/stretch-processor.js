// A corrected buffer-mode process() for signalsmith-stretch 1.3.2's
// AudioWorkletProcessor (the vendored file stays byte for byte).
// Upstream copies queued input into the analysis window with a position that
// is only right while ONE buffer is queued: with several (streaming, as both
// the preview and the export feed it) it reads the wrong samples or throws
// RangeError. This subclass replaces only that copy; time map, loop points,
// pitch settings, seek and output are the upstream logic. Live-input and
// inactive blocks go to upstream unchanged.
// Used by the worklet module (stretch-worklet.js) and the engine worker's
// headless driver (stretch.js). Globals: sampleRate, currentTime.
export function fixProcessor(Base){
  return class SoundstageStretchProcessor extends Base {
    process(inputList,outputList,parameters){
      if(!this.wasmReady || !outputList[0]?.length) return super.process(inputList,outputList,parameters)
      const outputTime=currentTime+this.outputLatencySeconds
      while(this.timeMap.length>1 && this.timeMap[1].output<=outputTime) this.timeMap.shift()
      const seg=this.timeMap[0]
      if(!seg.active || inputList[0]?.length || outputList[0].length!==this.channels) return super.process(inputList,outputList,parameters)
      const wasm=this.wasmModule
      wasm._setTransposeSemitones(seg.semitones,seg.tonalityHz/sampleRate)
      wasm._setFormantSemitones(seg.formantSemitones,seg.formantCompensation)
      wasm._setFormantBase(seg.formantBaseHz/sampleRate)
      const block=outputList[0][0].length
      let memory=wasm.exports ? wasm.exports.memory.buffer : wasm.HEAP8.buffer
      let inputTime=seg.input+(outputTime-seg.output)*seg.rate
      const loop=seg.loopEnd-seg.loopStart
      if(loop>0 && inputTime>=seg.loopEnd){ seg.input-=loop; inputTime-=loop }
      inputTime+=this.inputLatencySeconds
      const end=Math.round(inputTime*sampleRate), start=end-this.bufferLength
      const windows=outputList[0].map((_,c)=>new Float32Array(memory,this.buffersIn[c],this.bufferLength))
      for(const w of windows) w.fill(0)
      // Queued buffers are back to back from audioBuffersStart (absolute samples).
      let at=this.audioBuffersStart
      for(const buffer of this.audioBuffers){
        const len=buffer[0].length, from=Math.max(start,at), to=Math.min(end,at+len)
        if(to>from) windows.forEach((w,c)=>w.set(buffer[c%buffer.length].subarray(from-at,to-at),from-start))
        at+=len
        if(at>=end) break
      }
      wasm._seek(this.bufferLength,seg.rate)
      wasm._process(0,block)
      this.timeIntervalCounter-=block
      if(this.timeIntervalCounter<=0){ this.timeIntervalCounter=this.timeIntervalSamples; this.port.postMessage(['time',inputTime]) }
      memory=wasm.exports ? wasm.exports.memory.buffer : wasm.HEAP8.buffer
      outputList[0].forEach((channel,c)=>channel.set(new Float32Array(memory,this.buffersOut[c],block)))
      return true
    }
  }
}

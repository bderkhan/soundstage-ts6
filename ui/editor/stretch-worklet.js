// The preview's stretch AudioWorklet module (stretch.js sets
// SignalsmithStretch.moduleUrl to this file: no blob:, CSP script-src 'self').
// Module order matters: the capture shim runs before the vendored library.
import {capturedProcessor,registerFixed} from './stretch-capture.js'
import '../vendor/signalsmith-stretch/SignalsmithStretch.mjs'
import {fixProcessor} from './stretch-processor.js'

const Base=capturedProcessor()
if(!Base) throw new Error('signalsmith-stretch did not register its processor')
registerFixed('signalsmith-stretch',fixProcessor(Base))

// The device might capture at 44.1 or 48 kHz. Average the samples in each
// 1/16000s interval and send 40ms of signed mono PCM at a time.
class DictationProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.frame = new Int16Array(640);
    this.offset = this.phase = this.sum = this.count = 0;
  }

  process(inputs) {
    const samples = inputs[0]?.[0];
    if (!samples) return true;
    for (const sample of samples) {
      this.sum += sample;
      this.count++;
      this.phase += 16000;
      if (this.phase < sampleRate) continue;
      this.phase -= sampleRate;
      this.frame[this.offset++] = Math.max(-32768, Math.min(32767, this.sum / this.count * 32768));
      this.sum = this.count = 0;
      if (this.offset === this.frame.length) {
        this.port.postMessage(this.frame, [this.frame.buffer]);
        this.frame = new Int16Array(640);
        this.offset = 0;
      }
    }
    return true;
  }
}
registerProcessor('photo-dictation', DictationProcessor);

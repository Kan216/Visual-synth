import workletUrl from './worklet?worker&url';
import type { AudioCommand, AudioReport } from '../core/types';

/** Owns the AudioContext. Everything that makes sound lives in the worklet. */
export class AudioEngine {
  private context: AudioContext | null = null;
  private node: AudioWorkletNode | null = null;
  private analyser: AnalyserNode | null = null;
  private starting: Promise<void> | null = null;
  private tape: MediaRecorder | null = null;
  private parts: Blob[] = [];
  onReport: (report: AudioReport) => void = () => {};

  /**
   * Must be called directly from a tap: phones only let sound start from one.
   * Safe to call again; it resumes a paused engine.
   */
  start(): Promise<void> {
    if (!this.context) {
      // Lets iOS play with the ringer switch on silent, like a music app.
      const session = (navigator as { audioSession?: { type: string } }).audioSession;
      if (session) session.type = 'playback';
      this.context = new AudioContext({ latencyHint: 'interactive' });
      this.starting = this.build(this.context).catch((e) => {
        void this.context?.close();
        this.context = null;
        throw e;
      });
    }
    const resumed = this.context.resume();
    return Promise.all([this.starting, resumed]).then(() => undefined);
  }

  private async build(context: AudioContext): Promise<void> {
    await context.audioWorklet.addModule(workletUrl);
    const node = new AudioWorkletNode(context, 'visual-synth', {
      numberOfInputs: 0,
      outputChannelCount: [2],
    });
    node.port.onmessage = (e: MessageEvent<AudioReport>) => this.onReport(e.data);
    const analyser = context.createAnalyser();
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0.75;
    node.connect(analyser).connect(context.destination);
    this.node = node;
    this.analyser = analyser;
  }

  /** A direct line into the audio thread, to hand to the tracking worker. */
  openPort(): MessagePort {
    if (!this.node) throw new Error('The audio engine has not started');
    const { port1, port2 } = new MessageChannel();
    this.node.port.postMessage({ type: 'connect', port: port1 }, [port1]);
    return port2;
  }

  send(command: AudioCommand): void {
    this.node?.port.postMessage(command);
  }

  /** Whether this device can keep a performance as a sound file. */
  static get canTape(): boolean {
    return typeof MediaRecorder !== 'undefined';
  }

  /** Starts keeping what the app plays. This is the app's own sound; no microphone is involved. */
  startTape(): void {
    if (!this.context || !this.analyser || this.tape) return;
    const out = this.context.createMediaStreamDestination();
    this.analyser.connect(out);
    const type = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm'].find((t) => MediaRecorder.isTypeSupported(t));
    this.tape = new MediaRecorder(out.stream, { ...(type ? { mimeType: type } : {}), audioBitsPerSecond: 160_000 });
    const parts: Blob[] = (this.parts = []);
    this.tape.addEventListener('dataavailable', (e) => e.data.size && parts.push(e.data));
    this.tape.addEventListener('stop', () => this.analyser?.disconnect(out));
    this.tape.start(1000);
  }

  /** Ends the recording and hands it over, or null when none was running. */
  stopTape(): Promise<Blob | null> {
    const tape = this.tape;
    this.tape = null;
    if (!tape || tape.state === 'inactive') return Promise.resolve(null);
    return new Promise((resolve) => {
      const parts = this.parts;
      tape.addEventListener('stop', () => resolve(new Blob(parts, { type: tape.mimeType })));
      tape.stop();
    });
  }

  /** Phone calls and app switches can stop audio behind our back. */
  get running(): boolean {
    return this.context?.state === 'running';
  }

  async pause(): Promise<void> {
    this.send({ type: 'allOff' });
    await this.context?.suspend();
  }

  /** Output delay in milliseconds, as reported by the device. */
  get outputLatencyMs(): number {
    const c = this.context;
    return c ? (c.baseLatency + (c.outputLatency || 0)) * 1000 : 0;
  }

  /** Copies the latest waveform into `out`; false when there is no sound yet. */
  readWave(out: Float32Array<ArrayBuffer>): boolean {
    if (!this.analyser || !this.running) return false;
    this.analyser.getFloatTimeDomainData(out);
    return true;
  }
}

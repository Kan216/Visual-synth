/**
 * One Euro filter (Casiez et al., 2012): smooths hard when the hand is still,
 * and gets out of the way when it moves fast, so jitter goes without adding lag.
 */
export class OneEuro {
  private value = 0;
  private slope = 0;
  private time = -1;

  constructor(
    private readonly minCutoff: number,
    private readonly beta: number,
    private readonly slopeCutoff = 2,
  ) {}

  next(x: number, tMs: number): number {
    if (this.time < 0) {
      this.time = tMs;
      this.value = x;
      return x;
    }
    const dt = Math.max((tMs - this.time) / 1000, 1e-3);
    this.time = tMs;
    this.slope += alpha(this.slopeCutoff, dt) * ((x - this.value) / dt - this.slope);
    this.value += alpha(this.minCutoff + this.beta * Math.abs(this.slope), dt) * (x - this.value);
    return this.value;
  }

  reset(): void {
    this.time = -1;
    this.slope = 0;
  }
}

function alpha(cutoff: number, dt: number): number {
  return 1 / (1 + 1 / (2 * Math.PI * cutoff * dt));
}

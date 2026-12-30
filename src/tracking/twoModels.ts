import { distinct, type Detection } from './handTracker';

type Look<I> = (image: I, t: number) => Detection[];

const TIMING = {
  /** One hand must have been alone for this long before the quick model takes over, in milliseconds. */
  alone: 700,
  /** After two hands were up, the second is probably coming back, so keep looking for longer. */
  afterTwo: 2500,
  /** While one hand plays, look for another this often. */
  search: 350,
} as const;

/**
 * Asked for two hands, the model searches the whole picture for a second one
 * in every frame that shows only one. That search costs as much as following
 * the hand, so playing with one hand would be half as fast as it can be. A
 * second copy of the model that wants one hand never searches once it has it.
 */
export class TwoModels<I> {
  private single = false;
  private aloneSince = -1;
  private pairAt = -Infinity;
  private searchedAt = 0;
  /** Follows one hand. Arrives later than the other, or never. */
  one: Look<I> | null = null;

  constructor(private readonly two: Look<I>) {}

  look(image: I, t: number): Detection[] {
    if (!this.one || !this.single) return this.search(image, t);
    if (t - this.searchedAt >= TIMING.search) {
      const found = this.search(image, t);
      if (found.length) return found;
    }
    const found = this.one(image, t);
    if (found.length) return found;
    // Lost it. The other model looks everywhere, in the same picture.
    this.single = false;
    this.aloneSince = -1;
    return this.searchedAt === t ? [] : this.search(image, t);
  }

  private search(image: I, t: number): Detection[] {
    this.searchedAt = t;
    const found = distinct(this.two(image, t), 0.75);
    if (found.length > 1) this.pairAt = t;
    if (found.length !== 1) this.aloneSince = -1;
    else if (this.aloneSince < 0) this.aloneSince = t;
    this.single = found.length === 1 && t - this.aloneSince >= TIMING.alone && t - this.pairAt >= TIMING.afterTwo;
    return found;
  }
}

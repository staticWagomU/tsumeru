// A negative result only describes one area on one parent. Advancing the
// parent invalidates it, including when another area supplied the change.
type Area = {
  name: string;
  misses: number;
  stop?: "no-hypothesis" | "plateau" | "evaluation-error";
};

export class SearchQueue {
  private cursor = 0;
  readonly areas: Area[];

  constructor(names: string[], private readonly plateauAttempts: number) {
    this.areas = names.map((name) => ({ name, misses: 0 }));
  }

  next() {
    for (let index = 0; index < this.areas.length; index++) {
      const area = this.areas[this.cursor]!;
      this.cursor = (this.cursor + 1) % this.areas.length;
      if (!area.stop) return area;
    }
  }

  miss(area: Area) {
    if (++area.misses >= this.plateauAttempts) area.stop = "plateau";
  }

  advance() {
    for (const area of this.areas) {
      area.misses = 0;
      delete area.stop;
    }
  }

  get complete() {
    return this.areas.every((area) => area.stop === "no-hypothesis" || area.stop === "plateau");
  }

  get outcome() {
    if (!this.complete) return "search-incomplete";
    return this.areas.some(area => area.stop === "plateau") ? "search-plateau" : "search-exhausted";
  }
}

export class EMASmoother {
  private value: number | null = null;
  constructor(private readonly alpha: number = 0.4) {}

  push(x: number): number {
    this.value = this.value === null ? x : this.alpha * x + (1 - this.alpha) * this.value;
    return this.value;
  }

  get(): number | null {
    return this.value;
  }
}
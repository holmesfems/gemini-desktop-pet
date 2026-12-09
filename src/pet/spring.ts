export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function expSmooth(current: number, target: number, rate: number, dt: number): number {
  const alpha = 1 - Math.exp(-Math.max(0, rate) * Math.max(0, dt));
  return current + (target - current) * alpha;
}

/**
 * Lightweight 2nd-order damped spring for bouncy ears, hair, head tilt, and tail physics.
 */
export class Spring1D {
  public value: number;
  public velocity: number;
  public stiffness: number;
  public damping: number;

  constructor(initial = 0, stiffness = 140, damping = 16) {
    this.value = initial;
    this.velocity = 0;
    this.stiffness = stiffness;
    this.damping = damping;
  }

  public impulse(deltaVelocity: number): void {
    this.velocity += deltaVelocity;
  }

  public step(target: number, dt: number): number {
    const safeDt = Math.min(dt, 0.05);
    const accel = (target - this.value) * this.stiffness - this.velocity * this.damping;
    this.velocity += accel * safeDt;
    this.value += this.velocity * safeDt;
    return this.value;
  }
}

export class Spring2D {
  public readonly x: Spring1D;
  public readonly y: Spring1D;

  constructor(initX = 0, initY = 0, stiffness = 130, damping = 15) {
    this.x = new Spring1D(initX, stiffness, damping);
    this.y = new Spring1D(initY, stiffness, damping);
  }

  public impulse(vx: number, vy: number): void {
    this.x.impulse(vx);
    this.y.impulse(vy);
  }

  public step(targetX: number, targetY: number, dt: number): { x: number; y: number } {
    return {
      x: this.x.step(targetX, dt),
      y: this.y.step(targetY, dt),
    };
  }
}

/**
 * 零依赖、确定性种子的属性测试（Property-based Testing）辅助工具。
 * 默认使用固定种子保证 CI / 本地可复现；可通过环境变量 PROP_SEED 覆盖种子。
 */

export class Rng {
  private state: number;

  constructor(seed: number) {
    this.state = seed >>> 0;
  }

  /** Mulberry32 PRNG，返回 [0, 1) */
  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(this.state ^ (this.state >>> 15), 1 | this.state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  int(min: number, max: number): number {
    return min + Math.floor(this.next() * (max - min + 1));
  }

  bool(probability = 0.5): boolean {
    return this.next() < probability;
  }

  pick<T>(items: readonly T[]): T {
    if (items.length === 0) {
      throw new Error('Rng.pick requires a non-empty array');
    }
    return items[this.int(0, items.length - 1)]!;
  }

  string(alphabet: string, minLen: number, maxLen: number): string {
    const len = this.int(minLen, maxLen);
    let out = '';
    for (let i = 0; i < len; i += 1) {
      out += alphabet[this.int(0, alphabet.length - 1)];
    }
    return out;
  }

  asciiWord(minLen = 4, maxLen = 12): string {
    return this.string('abcdefghijklmnopqrstuvwxyz', minLen, maxLen);
  }

  hex(len: number): string {
    return this.string('0123456789abcdef', len, len);
  }

  array<T>(minLen: number, maxLen: number, itemGen: () => T): T[] {
    const len = this.int(minLen, maxLen);
    const out: T[] = [];
    for (let i = 0; i < len; i += 1) {
      out.push(itemGen());
    }
    return out;
  }
}

export interface PropertyOptions {
  runs?: number;
  seed?: number;
}

export async function forAll<T>(
  options: PropertyOptions,
  generate: (rng: Rng, iteration: number) => T,
  property: (sample: T, iteration: number) => void | Promise<void>
): Promise<void> {
  const runs = options.runs ?? 60;
  const envSeed = process.env.PROP_SEED ? Number.parseInt(process.env.PROP_SEED, 10) : undefined;
  const seed = Number.isFinite(envSeed) ? (envSeed as number) : (options.seed ?? 0x20261210);
  const rng = new Rng(seed);

  for (let i = 0; i < runs; i += 1) {
    const sample = generate(rng, i);
    try {
      await property(sample, i);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      const serialized = safeSerialize(sample);
      throw new Error(
        `属性断言失败 (seed=${seed}, run=${i + 1}/${runs}): ${detail}\n反例输入: ${serialized}`,
        { cause: error }
      );
    }
  }
}

function safeSerialize(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

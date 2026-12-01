// 41 timestamp bits, 10 worker bits, 12 sequence bits. IDs travel as strings.
export const SNOWFLAKE_EPOCH = Date.UTC(2025, 0, 1);
export const isSnowflakeId = (value: unknown): value is string =>
  typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value) && BigInt(value) <= 9223372036854775807n;

export class SnowflakeGenerator {
  private lastTime = -1;
  private sequence = 0;
  constructor(private readonly workerId: number, private readonly now = Date.now) {
    if (!Number.isInteger(workerId) || workerId < 0 || workerId > 1023) {
      throw new Error('SNOWFLAKE_WORKER_ID must be an integer from 0 to 1023');
    }
  }
  next(): string {
    const time = this.now() - SNOWFLAKE_EPOCH;
    if (!Number.isSafeInteger(time) || time < 0 || time >= 2 ** 41) throw new Error('Snowflake timestamp is out of range');
    if (time < this.lastTime) throw new Error('Clock moved backwards; refusing to generate duplicate IDs');
    const sequence = time === this.lastTime ? this.sequence + 1 : 0;
    if (sequence > 4095) throw new Error('Snowflake sequence exhausted; retry after the next millisecond');
    this.lastTime = time;
    this.sequence = sequence;
    return ((BigInt(time) << 22n) | (BigInt(this.workerId) << 12n) | BigInt(sequence)).toString();
  }
}

// All central-server entities share one generator and sequence.
const generator = new SnowflakeGenerator(Number(process.env.SNOWFLAKE_WORKER_ID ?? 0));
export const nextSnowflakeId = () => generator.next();

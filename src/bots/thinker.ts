import { Worker } from 'node:worker_threads';
import type { BotCommand } from '../games/bot-moves.js';
import type { Question } from './decide.js';

/** An unused thread gives its memory back after this time. */
const IDLE_MS = 60_000;
/** Far more than any decision takes. Only a bug can need so long. */
const STUCK_MS = 45_000;
interface Waiting { resolve: (command: BotCommand | null) => void; reject: (error: Error) => void }

/**
 * Bots think in a thread of their own, one after the other, so that the rooms never wait for them.
 * The more bots are thinking, the less time each one gets.
 */
export class Thinker {
    private worker?: Worker;
    private idle?: ReturnType<typeof setTimeout>;
    private stuck?: ReturnType<typeof setTimeout>;
    private readonly waiting = new Map<number, Waiting>();
    private count = 0;

    constructor(private readonly file = new URL('./worker.js', import.meta.url)) {}

    think(question: Question): Promise<BotCommand | null> {
        return new Promise((resolve, reject) => {
            const n = ++this.count, ms = Math.max(80, question.ms / (1 + this.waiting.size));
            this.waiting.set(n, { resolve, reject });
            clearTimeout(this.idle);
            try {
                this.worker ??= this.start();
                this.worker.postMessage({ n, question: { ...question, ms } });
                this.watch();
            } catch (error) {
                this.fail(error as Error);
            }
        });
    }

    private start() {
        const worker = new Worker(this.file, { resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 16 } });
        worker.unref();
        worker.on('message', ({ n, command, error }: { n: number; command: BotCommand | null; error?: string }) => {
            const asked = this.waiting.get(n);
            this.waiting.delete(n);
            if (error === undefined) asked?.resolve(command);
            else asked?.reject(new Error(error));
            this.watch();
        });
        worker.on('error', error => { if (this.worker === worker) this.fail(error as Error); });
        worker.on('exit', () => { if (this.worker === worker) this.fail(new Error('The bots stopped.')); });
        return worker;
    }

    private watch() {
        clearTimeout(this.stuck);
        clearTimeout(this.idle);
        if (this.waiting.size) this.stuck = setTimeout(() => this.fail(new Error('A bot took too long.')), STUCK_MS).unref();
        else this.idle = setTimeout(() => this.stop(), IDLE_MS).unref();
    }

    /** Everybody who waits goes on without an answer. The next question starts a new thread. */
    private fail(error: Error) {
        const all = [...this.waiting.values()];
        this.waiting.clear();
        this.stop();
        for (const { reject } of all) reject(error);
    }

    private stop() {
        const worker = this.worker;
        this.worker = undefined;
        clearTimeout(this.idle);
        clearTimeout(this.stuck);
        void worker?.terminate();
    }

    destroy() { this.fail(new Error('The server is closing.')); }
}

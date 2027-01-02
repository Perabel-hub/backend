import { setPriority } from 'node:os';
import { parentPort } from 'node:worker_threads';
import { decide, prepare, type Question } from './decide.js';

// On Linux this only concerns the thread itself: whoever plays or chats goes first.
try { setPriority(0, 15); } catch { /* Not allowed everywhere. */ }

parentPort!.on('message', async ({ n, question }: { n: number; question: Question }) => {
    try {
        await prepare(question);
        parentPort!.postMessage({ n, command: decide(question) });
    } catch (error) {
        parentPort!.postMessage({ n, error: error instanceof Error ? error.message : String(error) });
    }
});

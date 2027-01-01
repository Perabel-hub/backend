import { createConnection } from 'node:net';

// RESP2 subset. Values are authenticated base64 envelopes, never raw room data.
export function command(host: string, args: string[], port = 6379) {
    return new Promise<string>((resolve, reject) => {
        const socket = createConnection({ host, port });
        const timeout = setTimeout(() => socket.destroy(new Error('mirror timeout')), 750);
        socket.on('close', () => { clearTimeout(timeout); reject(new Error('mirror closed')); });
        socket.on('error', reject);
        socket.once('connect', () => socket.write('*' + args.length + '\r\n' +
            args.map(v => '$' + Buffer.byteLength(v) + '\r\n' + v + '\r\n').join('')));
        let data = '';
        socket.setEncoding('ascii');
        socket.on('data', (chunk: string) => {
            data += chunk;
            if (data.length > 8_388_608) return socket.destroy();
            const end = data.indexOf('\r\n');
            if (end < 0) return;
            if (data.startsWith('+OK\r\n')) resolve('OK');
            else if (data.startsWith('$')) {
                const size = Number(data.slice(1, end));
                if (size >= 0 && data.length < end + size + 4) return;
                if (size >= 0) resolve(data.slice(end + 2, end + size + 2));
            }
            socket.destroy();
        });
    });
}

export class Mirror {
    private readonly nodes = ['state-a', 'state-b'];
    private readonly pending = new Map<string, [string, string]>();
    private running = 0;
    readonly health: Record<string, { ok: boolean; at: number }> = {};
    write(code: string, key: string, value: string) {
        // Bound concurrent writes and coalesce bursts for the same room.
        this.pending.set(code, [key, value]);
        this.pump();
    }
    private pump() {
        if (this.running >= 8) return;
        const item = this.pending.entries().next().value;
        if (!item) return;
        const [code, [key, value]] = item;
        this.pending.delete(code);
        this.running++;
        void Promise.all(this.nodes.map(async host => {
            const ok = await command(host, ['SET', key, value, 'EX', '600']).then(r => r === 'OK', () => false);
            this.health[host] = { ok, at: Date.now() };
        })).finally(() => { this.running--; this.pump(); });
    }
    read(key: string) {
        return Promise.any(this.nodes.map(host => command(host, ['GET', key])));
    }
}

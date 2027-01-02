import { DatabaseSync } from 'node:sqlite';
import { randomBytes, randomUUID, createCipheriv, createDecipheriv } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { GameRoom } from '../room.types.js';
import { Mirror } from './mirror.js';

export type Checkpoint = {
    room: GameRoom;
    accounts: [string, string][];
    kicked: string[];
    left: string[];
    password: string;
    paused?: number;
    accepted?: string[];
    /** When somebody in the room last did something. */
    inputAt?: number;
};
type Row = { code: string; owner: string; version: string; body: string; summary: string };
export type Summary = GameRoom & { owner: string; active: boolean };

// One local Docker volume per environment. SQLite serializes slot claims and deletions.
// No shared network filesystem, no cross-host locks and no Redis election.
export class Directory {
    private db: DatabaseSync;
    private cached?: { revision: number; rooms: Summary[] };
    private key: Buffer;
    readonly mirror = new Mirror();
    constructor(readonly slot: string, path = '/app/rooms/live.db') {
        if (!/^[abc]$/.test(slot)) throw Error('invalid release slot');
        this.db = new DatabaseSync(path);
        this.db.exec(`PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
            CREATE TABLE IF NOT EXISTS secrets (id INTEGER PRIMARY KEY, value BLOB);
            CREATE TABLE IF NOT EXISTS rooms (code TEXT PRIMARY KEY, owner TEXT, version TEXT, body TEXT, summary TEXT);
            CREATE TABLE IF NOT EXISTS seats (account TEXT PRIMARY KEY, code TEXT REFERENCES rooms(code) ON DELETE CASCADE);
            CREATE TABLE IF NOT EXISTS presence (slot TEXT PRIMARY KEY, at INTEGER, body TEXT);
            CREATE TABLE IF NOT EXISTS revision (id INTEGER PRIMARY KEY, n INTEGER);
            INSERT OR IGNORE INTO revision VALUES(1,0);
            CREATE TRIGGER IF NOT EXISTS room_added AFTER INSERT ON rooms BEGIN UPDATE revision SET n=n+1; END;
            CREATE TRIGGER IF NOT EXISTS room_removed AFTER DELETE ON rooms BEGIN UPDATE revision SET n=n+1; END;
            CREATE TRIGGER IF NOT EXISTS room_changed AFTER UPDATE OF summary ON rooms
              WHEN old.summary <> new.summary BEGIN UPDATE revision SET n=n+1; END;
            CREATE TABLE IF NOT EXISTS control (id INTEGER PRIMARY KEY, body TEXT);`);
        this.db.prepare('INSERT OR IGNORE INTO secrets VALUES (1, ?)').run(randomBytes(32));
        this.key = Buffer.from(this.db.prepare('SELECT value FROM secrets WHERE id=1').get()!.value as Uint8Array);
    }
    routes(): {live: string; web: string; draining?: string[]} {
        return JSON.parse(readFileSync('/state/routes.json', 'utf8'));
    }
    owner(account: string) {
        return this.db.prepare('SELECT owner FROM seats JOIN rooms USING(code) WHERE account=?').get(account)?.owner as string | undefined;
    }
    available(code: string) {
        return !this.db.prepare('SELECT 1 FROM rooms WHERE code=?').get(code);
    }
    list(): Summary[] {
        const revision = Number(this.db.prepare('SELECT n FROM revision WHERE id=1').get()!.n);
        if (this.cached?.revision === revision) return this.cached.rooms;
        const rooms = this.db.prepare('SELECT summary FROM rooms ORDER BY rowid').all().map(row => JSON.parse(String(row.summary)));
        this.cached = { revision, rooms };
        return rooms;
    }
    remove(code: string) {
        this.db.prepare('DELETE FROM rooms WHERE code=? AND owner=?').run(code, this.slot);
    }
    save(state: Checkpoint, summary: GameRoom, active: boolean) {
        const code = state.room.roomCode;
        const version = 'perabel:v1:' + randomUUID();
        const iv = randomBytes(12);
        const cipher = createCipheriv('aes-256-gcm', this.key, iv);
        cipher.setAAD(Buffer.from(version));
        const encrypted = Buffer.concat([cipher.update(JSON.stringify(state)), cipher.final()]);
        const body = Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64');
        this.db.exec('BEGIN IMMEDIATE');
        try {
            const result = this.db.prepare(`INSERT INTO rooms VALUES(?,?,?,?,?)
                ON CONFLICT(code) DO UPDATE SET body=excluded.body,summary=excluded.summary,version=excluded.version
                WHERE rooms.owner=excluded.owner`).run(code, this.slot, version, body, JSON.stringify({...summary, owner:this.slot, active}));
            if (!result.changes) throw Error('room owned by another slot');
            this.db.prepare('DELETE FROM seats WHERE code=?').run(code);
            for (const [,account] of state.accounts)
                this.db.prepare('INSERT INTO seats VALUES(?,?)').run(account, code);
            this.db.exec('COMMIT');
        } catch (error) {
            this.db.exec('ROLLBACK');
            throw error;
        }
        this.mirror.write(code, version, body);
    }
    async restore() {
        const rows = this.db.prepare('SELECT code,version FROM rooms WHERE owner=?').all(this.slot) as unknown as Row[];
        const states: Checkpoint[] = [];
        const budget = Date.now() + 1500;
        const fallback = this.db.prepare('SELECT body FROM rooms WHERE owner=? AND code=? AND version=?');
        for (let i=0; i<rows.length; i+=16) {
            states.push(...await Promise.all(rows.slice(i,i+16).map(async row => {
                // The authenticated version binds the cache entry to the locally committed revision.
                const cached = Date.now() < budget ? await this.mirror.read(row.version).catch(() => undefined) : undefined;
                const body = cached ?? fallback.get(this.slot, row.code, row.version)?.body;
                if (typeof body !== 'string') throw Error('checkpoint unavailable');
                const bytes = Buffer.from(body, 'base64');
                const cipher = createDecipheriv('aes-256-gcm', this.key, bytes.subarray(0,12));
                cipher.setAAD(Buffer.from(row.version));
                cipher.setAuthTag(bytes.subarray(12,28));
                const state: Checkpoint = JSON.parse(Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString());
                if (state.room.roomCode !== row.code) throw Error('invalid checkpoint');
                return state;
            })));
        }
        return states;
    }
    publish(value: unknown) {
        this.db.prepare('INSERT OR REPLACE INTO presence VALUES(?,?,?)').run(this.slot,Date.now(),JSON.stringify(value));
    }
    peers<T>(): T[] {
        return this.db.prepare('SELECT body FROM presence WHERE slot<>? AND at>?').all(this.slot, Date.now()-5000).map(x=>JSON.parse(String(x.body)));
    }
    setMode(value: unknown) {
        this.db.prepare('INSERT OR REPLACE INTO control VALUES(1,?)').run(JSON.stringify(value));
    }
    mode() {
        const body = this.db.prepare('SELECT body FROM control WHERE id=1').get()?.body;
        return body ? JSON.parse(String(body)) : undefined;
    }
    close() { this.db.close(); }
}

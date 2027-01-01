import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import type { Connection } from 'mongoose';

export type MaintenanceMode = 'normal' | 'draining' | 'maintenance';
type StoredState = { _id: string; mode: MaintenanceMode; updatedAt: number };

/** The lobby owns the admission state. Persist it before acknowledging a change. */
@Injectable()
export class MaintenanceState implements OnModuleInit {
    private mode: MaintenanceMode = 'normal';
    private updatedAt = Date.now();
    constructor(@InjectConnection() private readonly connection?: Connection) {}
    private collection() { return this.connection?.collection<StoredState>('server_state'); }
    async onModuleInit() {
        const saved = await this.collection()?.findOne({ _id: 'maintenance' });
        if (saved) {
            // A bad stored state must not accidentally reopen admissions.
            this.mode = saved.mode === 'normal' || saved.mode === 'draining' ? saved.mode : 'maintenance';
            this.updatedAt = saved.updatedAt;
        }
    }
    shared?: { mode(): StoredState | undefined; setMode(value: unknown): void };
    snapshot() {
        const shared = this.shared?.mode();
        if (shared && shared.updatedAt >= this.updatedAt) {
            this.mode = shared.mode;
            this.updatedAt = shared.updatedAt;
        }
        return { mode: this.mode, updatedAt: this.updatedAt };
    }
    async set(mode: MaintenanceMode) {
        if (mode === this.snapshot().mode) return this.snapshot();
        const updatedAt = Date.now();
        await this.collection()?.updateOne({ _id: 'maintenance' }, { $set: { mode, updatedAt } }, { upsert: true });
        this.mode = mode;
        this.updatedAt = updatedAt;
        this.shared?.setMode({ mode, updatedAt });
        return this.snapshot();
    }
    assertOpen() {
        if (this.snapshot().mode !== 'normal') throw new Error('서버 점검 준비 중입니다. 새로운 방 생성과 게임 시작은 잠시 후 이용해 주세요.');
    }
}

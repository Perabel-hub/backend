// Diff only an already redacted, viewer-specific view. Never cache the raw room here.
export class RoomFrames {
    private readonly frames = new WeakMap<object, {id:string; number:number; fields:Map<string,string>}>();
    encode(client: object, view: { id: string }) {
        const old = this.frames.get(client);
        const fields = new Map<string,string>();
        const changed: Record<string,unknown> = {};
        for (const [key,value] of Object.entries(view)) {
            const encoded = JSON.stringify(value);
            if (encoded === undefined) continue;
            fields.set(key, encoded);
            if (old?.fields.get(key) !== encoded) changed[key] = value;
        }
        const number = old?.id === view.id ? old.number + 1 : 1;
        this.frames.set(client, { id:view.id, number, fields });
        if (!old || number % 25 === 1) return { number, full: true as const };
        const remove = [...old.fields.keys()].filter(key=>!fields.has(key));
        return { number, full: false as const, patch: { id:view.id, number, changed, remove } };
    }
    forget(client: object) { this.frames.delete(client); }
}

/** A room closes once nobody in it has done anything for this long, whether it waits or plays. */
export const IDLE_MS = 30 * 60_000;
/** How often the rooms are looked through. */
export const IDLE_SWEEP_MS = 10_000;

/** Pages send these by themselves, for instance after a lost connection. They do not show that somebody is there. */
const AUTOMATIC = new Set(['auth:refresh', 'room:recover', 'room:list', 'room:profile', 'game:loaded']);

export const isInput = (event: unknown) => typeof event === 'string' && !AUTOMATIC.has(event);

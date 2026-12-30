import { expect, it, vi } from "vitest";
import { AuthService } from "./auth.service.js";

const keys = { left: "ArrowLeft", right: "ArrowRight", turn: "ArrowUp", counter: "KeyZ", flip: "KeyA", down: "ArrowDown", drop: "Space", hold: "KeyC" };
const controls = { keys, das: 140, arr: 30, speed: 25, volume: 60 };
it("reads and writes only the session owner's settings", async () => {
  const updateOne = vi.fn(() => ({ exec: async () => ({ matchedCount: 1 }) }));
  const auth = Object.assign(Object.create(AuthService.prototype), {
    refreshSession: async () => ({ user: { _id: "db1", userId: "db1", blockControls: controls } }),
    users: { updateOne },
  }) as AuthService;
  expect(await auth.blockControls("session", "db1")).toEqual({ controls });
  await expect(auth.blockControls("session", "other", controls)).rejects.toThrow();
  for (const invalid of [{ volume: 101 }, { das: 1 }, { keys: { ...keys, hold: "KeyR" } }, { keys: { ...keys, hold: "Space" } }, { extra: true }]) {
    await expect(auth.blockControls("session", "db1", { ...controls, ...invalid })).rejects.toThrow();
  }
  await expect(auth.blockControls("session", "db1", { ...controls, keys: { ...keys, restart: "Space" } })).rejects.toThrow();
  expect(updateOne).not.toHaveBeenCalled();
  const remapped = { ...controls, keys: { ...keys, restart: "KeyC", hold: "KeyR" } };
  await expect(auth.blockControls("session", "db1", remapped)).resolves.toEqual({ controls: remapped });
  await auth.blockControls("session", "db1", controls);
  expect(updateOne).toHaveBeenCalledWith({ _id: "db1" }, { $set: { blockControls: controls } });
});

// Guests can never reach a room mutation, even by emitting events manually.
export function allowGuestPacket(packet: unknown[], next: () => void): void {
  if (packet[0] === 'room:list') { next(); return; }
  const acknowledge = packet.at(-1);
  if (typeof acknowledge === 'function') acknowledge({ success: false, message: '로그인이 필요합니다.' });
}

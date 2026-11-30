import 'reflect-metadata';
import test from 'node:test';

test('Nest HTTP and WebSocket packages load together without missing internal exports', async () => {
  await Promise.all([
    import('@nestjs/core'),
    import('@nestjs/platform-express'),
    import('@nestjs/platform-socket.io'),
    import('@nestjs/websockets'),
  ]);
});

import { Server } from 'socket.io';
import { config } from './config.js';
import { verifyToken } from './middleware/auth.js';

let io = null;

export function initRealtime(httpServer) {
  io = new Server(httpServer, { cors: { origin: config.corsOrigin } });
  io.use((socket, next) => {
    try {
      socket.user = verifyToken(socket.handshake.auth?.token);
      next();
    } catch {
      next(new Error('unauthorized'));
    }
  });
  io.on('connection', (socket) => {
    socket.join(`org:${socket.user.orgId}`);
    socket.join(`user:${socket.user.id}`);
  });
  return io;
}

/** Push everything a committed cascade produced to connected clients. */
export function publish(ctx) {
  if (!io) return;
  const room = io.to(`org:${ctx.orgId}`);
  for (const e of ctx.events) room.emit(e.type, { dominoId: e.dominoId, ...e.payload });
  for (const c of ctx.credits) io.to(`user:${c.userId}`).emit('reward.credited', c);
  if (ctx.events.length) {
    room.emit('board.changed', { fell: ctx.fell, unlocked: ctx.unlocked, actorId: ctx.actorId });
  }
}

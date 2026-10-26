import { Server } from 'socket.io';
import { config } from './config.js';
import { loadSession } from './middleware/auth.js';

let io = null;

export function initRealtime(httpServer) {
  io = new Server(httpServer, { cors: { origin: config.corsOrigins.includes('*') ? true : config.corsOrigins } });
  io.use(async (socket, next) => {
    try {
      socket.user = await loadSession(socket.handshake.auth?.token);
      next();
    } catch (err) {
      // Only a bad token or lost membership means "sign in again"; a database hiccup should just retry.
      const authFailure = err?.status === 401 || ['JsonWebTokenError', 'TokenExpiredError'].includes(err?.name);
      next(new Error(authFailure ? 'unauthorized' : 'unavailable'));
    }
  });
  io.on('connection', (socket) => {
    // Guests don't hear workspace events (they carry titles); they only get "something changed, refresh".
    socket.join(socket.user.role === 'guest' ? `guests:${socket.user.orgId}` : `org:${socket.user.orgId}`);
    socket.join(`user:${socket.user.id}`);
    if (socket.user.sid) socket.join(`session:${socket.user.sid}`);
  });
  return io;
}

/** Push everything a committed cascade produced to connected clients, then run the workspace's rules. */
export function publish(ctx) {
  if (!ctx.fromRule && ctx.events?.length) setImmediate(() => import('./engine/automations.js').then((m) => m.runAutomations(ctx)).catch(() => {}));
  if (!io) return;
  const room = io.to(`org:${ctx.orgId}`);
  for (const e of ctx.events) room.emit(e.type, { dominoId: e.dominoId, ...e.payload });
  for (const c of ctx.credits) io.to(`user:${c.userId}`).emit('reward.credited', c);
  for (const n of ctx.notifications ?? []) io.to(`user:${n.user_id}`).emit('notification', n);
  if (ctx.events.length) {
    room.emit('board.changed', { fell: ctx.fell, unlocked: ctx.unlocked, actorId: ctx.actorId });
    io.to(`guests:${ctx.orgId}`).emit('board.changed', {});
  }
}

/** Push something to one person (all their open tabs and devices). */
export function toUser(userId, event, payload) {
  if (io) io.to(`user:${userId}`).emit(event, payload);
}

/** How many sockets are connected right now (for /health). */
export const liveClients = () => io?.engine?.clientsCount ?? 0;

/** Drop every live connection of a user; each one must reconnect with a valid token (sign out everywhere). */
export function disconnectUser(userId) {
  if (io) io.in(`user:${userId}`).disconnectSockets(true);
}

/** Drop the live connection of one signed-in device. */
export function disconnectSession(sid) {
  if (io && sid) io.in(`session:${sid}`).disconnectSockets(true);
}

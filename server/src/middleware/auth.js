import jwt from 'jsonwebtoken';
import { config } from '../config.js';
import { AppError } from '../engine/errors.js';

export function signToken(user) {
  return jwt.sign(
    { sub: user.id, org: user.org_id, role: user.role, name: user.name },
    config.jwtSecret,
    { expiresIn: '7d' },
  );
}

export function verifyToken(token) {
  const p = jwt.verify(token, config.jwtSecret);
  return { id: p.sub, orgId: p.org, role: p.role, name: p.name };
}

export function requireAuth(req, _res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return next(new AppError(401, 'unauthorized', 'missing token'));
  try {
    req.user = verifyToken(token);
    next();
  } catch {
    next(new AppError(401, 'unauthorized', 'invalid or expired token'));
  }
}

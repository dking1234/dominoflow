import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const config = {
  port: Number(process.env.PORT || 4000),
  databaseUrl: process.env.DATABASE_URL || 'postgres://domino:domino@localhost:5433/dominoflow',
  jwtSecret: process.env.JWT_SECRET || 'dev-only-secret-change-me',
  corsOrigin: (process.env.CORS_ORIGIN || 'http://localhost:5173').split(',')[0].trim(),
  // Extra allowed origins, comma-separated (the first CORS_ORIGIN entry is the main one).
  corsOrigins: (process.env.CORS_ORIGIN || 'http://localhost:5173').split(',').map((s) => s.trim().replace(/\/$/, '')).filter(Boolean),
  // The built web app (npm run build) is served by the API, so the team can open http://<this-pc>:4000.
  // Desktop app releases (latest.json + the .exe); the desktop app updates itself from here.
  desktopReleases: path.resolve(serverDir, process.env.DESKTOP_RELEASES || 'desktop-releases'),
  webDist: path.resolve(serverDir, process.env.WEB_DIST || '../web/dist'),
  // Attachments are stored on disk here (one folder per workspace).
  uploadDir: path.resolve(serverDir, process.env.UPLOAD_DIR || 'uploads'),
  uploadMaxMb: Number(process.env.UPLOAD_MAX_MB || 10),
};

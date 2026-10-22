import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const config = {
  port: Number(process.env.PORT || 4000),
  databaseUrl: process.env.DATABASE_URL || 'postgres://domino:domino@localhost:5433/dominoflow',
  jwtSecret: process.env.JWT_SECRET || 'dev-only-secret-change-me',
  corsOrigin: process.env.CORS_ORIGIN || 'http://localhost:5173',
  // Attachments are stored on disk here (one folder per workspace).
  uploadDir: path.resolve(serverDir, process.env.UPLOAD_DIR || 'uploads'),
  uploadMaxMb: Number(process.env.UPLOAD_MAX_MB || 10),
};

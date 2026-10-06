import { migrate } from './migrator.js';
import { pool } from './pool.js';

migrate()
  .then(() => pool.end())
  .catch((err) => {
    console.error(err.message);
    process.exit(1);
  });

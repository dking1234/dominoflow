import { migrate, describeDbError } from './migrator.js';
import { pool } from './pool.js';

migrate()
  .then(() => pool.end())
  .catch((err) => {
    console.error(`Migration failed: ${describeDbError(err)}`);
    process.exit(1);
  });

import path from 'path';
import { fileURLToPath } from 'url';
import sqlite3 from './backend/node_modules/sqlite3/lib/sqlite3.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const dbPath = path.resolve(__dirname, 'backend', 'pos.db');

console.log('Connecting to SQLite database at:', dbPath);
const db = new sqlite3.Database(dbPath, (err) => {
  if (err) {
    console.error('Database connection error:', err);
    process.exit(1);
  }

  db.serialize(() => {
    console.log('Dropping tables...');
    const tablesToDrop = [
      'order_items',
      'orders',
      'sessions',
      'customers',
      'promotions',
      'coupons',
      'tables',
      'payment_methods',
      'products',
      'categories',
      'users'
    ];
    tablesToDrop.forEach((table) => {
      db.run(`DROP TABLE IF EXISTS ${table}`, (dropErr) => {
        if (dropErr) console.error(`Error dropping ${table} table:`, dropErr);
      });
    });

    console.log('Re-initializing tables and seeding data...');
    db.close(async () => {
      try {
        const { dbReady } = await import('./backend/database.js');
        if (dbReady) {
          await dbReady;
        }
        console.log('SQLite database rebuilt and seeded successfully!');
        process.exit(0);
      } catch (importErr) {
        console.error('Failed to import database.js for initialization:', importErr);
        process.exit(1);
      }
    });
  });
});

import path from 'path';
import { fileURLToPath } from 'url';
import sqlite3 from './backend/node_modules/sqlite3/lib/sqlite3.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const dbPath = path.resolve(__dirname, 'backend', 'pos.db');

const db = new sqlite3.Database(dbPath, (err) => {
  if (err) {
    console.error(err);
    process.exit(1);
  }
  db.all('PRAGMA table_info(users)', [], (infoErr, info) => {
    if (infoErr) console.error(infoErr);
    else console.log('Table columns:', info);

    db.all('SELECT id, name, username, role, archived FROM users', [], (usersErr, rows) => {
      if (usersErr) console.error(usersErr);
      else console.log('Users in database:', rows);
      db.close();
    });
  });
});

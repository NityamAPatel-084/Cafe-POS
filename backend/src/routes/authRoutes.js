import express from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import db from '../../database.js';
import { JWT_SECRET } from '../config.js';

const router = express.Router();

// Public signup ONLY creates customer accounts. Staff (cashier/cook/manager) accounts
// must be provisioned by an authenticated manager via POST /api/employees.
router.post('/signup', (req, res) => {
  const { name, email, password } = req.body || {};
  if (!name || typeof name !== 'string' || !name.trim()) {
    return res.status(400).json({ error: 'Name is required' });
  }
  if (!email || typeof email !== 'string' || !email.includes('@')) {
    return res.status(400).json({ error: 'A valid email address is required' });
  }
  if (!password || typeof password !== 'string' || password.length < 6) {
    return res.status(400).json({ error: 'Password must be at least 6 characters long' });
  }

  const hashedPassword = bcrypt.hashSync(password, 10);
  const username = email.trim().toLowerCase().split('@')[0];

  db.run(
    `INSERT INTO users (name, username, password, role, archived) VALUES (?, ?, ?, 'customer', 0)`,
    [name.trim(), username, hashedPassword],
    function (err) {
      if (err) return res.status(400).json({ error: 'An account with this email/username already exists' });
      res.status(201).json({ success: true, role: 'customer', username });
    }
  );
});

router.post('/login', (req, res) => {
  const { username, password, role } = req.body || {};
  if (!username || typeof username !== 'string' || !password || typeof password !== 'string') {
    return res.status(400).json({ error: 'Username and password are required' });
  }

  const trimmed = username.trim();
  const normalized = trimmed.includes('@') ? trimmed.split('@')[0] : trimmed;

  db.get(
    'SELECT * FROM users WHERE username = ? OR username = ? OR LOWER(username) = LOWER(?)',
    [trimmed, normalized, normalized],
    (err, user) => {
      if (err) return res.status(500).json({ error: 'Database error' });
      if (!user) return res.status(401).json({ error: 'Invalid credentials' });
      if (user.archived) return res.status(403).json({ error: 'Account archived' });

      const valid = bcrypt.compareSync(password, user.password);
      if (!valid) return res.status(401).json({ error: 'Invalid credentials' });

      if (role) {
        let expectedDbRole = '';
        if (role === 'admin') expectedDbRole = 'manager';
        else if (role === 'employee') expectedDbRole = 'cashier';
        else if (role === 'customer') expectedDbRole = 'customer';
        else if (role === 'cook') expectedDbRole = 'cook';

        if (expectedDbRole && user.role !== expectedDbRole) {
          return res.status(401).json({ error: 'Access denied: incorrect credentials for the selected role' });
        }
      }

      const token = jwt.sign(
        { id: user.id, username: user.username, role: user.role, name: user.name },
        JWT_SECRET,
        { expiresIn: '12h' }
      );
      res.json({ token, role: user.role, username: user.username, name: user.name });
    }
  );
});

// Disabled unauthenticated password overwrite to prevent account takeover.
// Managers can reset staff passwords from Admin Dashboard -> Barista Staff.
router.post('/forgot-password', (req, res) => {
  return res.status(403).json({
    error: 'Self-service password reset is disabled for security. Please ask a store manager to reset your password.'
  });
});

export default router;

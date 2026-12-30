import express from 'express';
import db from '../../database.js';
import { authenticateJWT, authorizeRoles } from '../middleware/auth.js';

const router = express.Router();

export default function (io) {
  router.get('/sessions/active', authenticateJWT, (req, res) => {
    db.get("SELECT * FROM sessions WHERE status = 'open' ORDER BY id DESC LIMIT 1", [], (err, row) => {
      if (err) return res.status(500).json({ error: err.message });
      res.json(row || null);
    });
  });

  router.post('/sessions/open', authenticateJWT, authorizeRoles('manager', 'cashier'), (req, res) => {
    const startBalance = req.body?.start_balance !== undefined ? Number(req.body.start_balance) : 0.0;
    if (!Number.isFinite(startBalance) || startBalance < 0) {
      return res.status(400).json({ error: 'Starting balance must be a non-negative number' });
    }
    const opened_at = new Date().toISOString();
    db.run(
      `INSERT INTO sessions (opened_at, start_balance, status) VALUES (?, ?, 'open')`,
      [opened_at, startBalance],
      function (err) {
        if (err) return res.status(500).json({ error: err.message });
        res.status(201).json({ id: this.lastID, opened_at, start_balance: startBalance, status: 'open' });
      }
    );
  });

  router.post('/sessions/close', authenticateJWT, authorizeRoles('manager', 'cashier'), (req, res) => {
    const { id } = req.body || {};
    const endBalance = req.body?.end_balance !== undefined ? Number(req.body.end_balance) : NaN;
    if (!id) {
      return res.status(400).json({ error: 'Session id is required' });
    }
    if (!Number.isFinite(endBalance) || endBalance < 0) {
      return res.status(400).json({ error: 'Closing balance must be a non-negative number' });
    }
    const closed_at = new Date().toISOString();
    db.run(
      `UPDATE sessions SET closed_at = ?, end_balance = ?, status = 'closed' WHERE id = ?`,
      [closed_at, endBalance, id],
      function (err) {
        if (err) return res.status(500).json({ error: err.message });
        if (this.changes === 0) return res.status(404).json({ error: 'Session not found' });

        db.run(`UPDATE orders SET status = 'Cancelled' WHERE session_id = ? AND status = 'Draft'`, [id]);

        io.emit('session_closed', { id: Number(id) });
        res.json({ id: Number(id), closed_at, end_balance: endBalance, status: 'closed' });
      }
    );
  });

  router.get('/sessions/summary/:id', authenticateJWT, (req, res) => {
    const sessionId = req.params.id;
    db.get(`SELECT * FROM sessions WHERE id = ?`, [sessionId], (err, session) => {
      if (err) return res.status(500).json({ error: err.message });
      if (!session) return res.status(404).json({ error: 'Session not found' });
      db.get(
        `SELECT SUM(total) as total_sales, COUNT(*) as order_count FROM orders WHERE session_id = ? AND payment_status = 'Paid'`,
        [sessionId],
        (salesErr, sales) => {
          if (salesErr) return res.status(500).json({ error: salesErr.message });
          res.json({
            session,
            totalSales: sales?.total_sales || 0.0,
            orderCount: sales?.order_count || 0
          });
        }
      );
    });
  });

  return router;
}

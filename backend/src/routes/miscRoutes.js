import express from 'express';
import bcrypt from 'bcryptjs';
import db from '../../database.js';
import { authenticateJWT, authorizeRoles } from '../middleware/auth.js';

const router = express.Router();

const VALID_ROLES = new Set(['manager', 'cashier', 'cook', 'customer']);
const VALID_DISCOUNT_TYPES = new Set(['percent', 'fixed']);
const VALID_PROMO_TYPES = new Set(['product', 'order']);

export default function (io, activeSockets) {
  // --- TABLES & FLOOR PLAN ---
  router.get('/tables', (req, res) => {
    db.all('SELECT * FROM tables', [], (err, rows) => {
      if (err) return res.status(500).json({ error: err.message });
      res.json(rows);
    });
  });

  router.post('/tables', authenticateJWT, authorizeRoles('manager', 'cashier'), (req, res) => {
    const { table_number, seats, floor } = req.body || {};
    if (!table_number || !String(table_number).trim()) {
      return res.status(400).json({ error: 'Table number is required' });
    }
    const parsedSeats = Number(seats);
    if (!Number.isInteger(parsedSeats) || parsedSeats <= 0) {
      return res.status(400).json({ error: 'Seats must be a positive integer' });
    }
    const safeFloor = floor && typeof floor === 'string' ? floor.trim() : 'Ground Floor';

    db.run(
      `INSERT INTO tables (table_number, seats, floor, status) VALUES (?, ?, ?, 'Inactive')`,
      [String(table_number).trim(), parsedSeats, safeFloor],
      function (err) {
        if (err) return res.status(500).json({ error: err.message });
        res.status(201).json({
          id: this.lastID,
          table_number: String(table_number).trim(),
          seats: parsedSeats,
          floor: safeFloor,
          status: 'Inactive'
        });
      }
    );
  });

  router.put('/tables/:id', authenticateJWT, authorizeRoles('manager', 'cashier'), (req, res) => {
    const { table_number, seats, floor, status, active_order_id } = req.body || {};
    db.get('SELECT * FROM tables WHERE id = ?', [req.params.id], (err, existing) => {
      if (err) return res.status(500).json({ error: err.message });
      if (!existing) return res.status(404).json({ error: 'Table not found' });

      const nextNumber = table_number !== undefined ? String(table_number).trim() : existing.table_number;
      const nextSeats = seats !== undefined ? Number(seats) : existing.seats;
      const nextFloor = floor !== undefined ? String(floor).trim() : existing.floor;
      const nextStatus = status !== undefined ? status : existing.status;
      const nextActiveOrder = active_order_id !== undefined ? active_order_id : existing.active_order_id;

      if (!Number.isInteger(nextSeats) || nextSeats <= 0) {
        return res.status(400).json({ error: 'Seats must be a positive integer' });
      }

      db.run(
        `UPDATE tables SET table_number = ?, seats = ?, floor = ?, status = ?, active_order_id = ? WHERE id = ?`,
        [nextNumber, nextSeats, nextFloor, nextStatus, nextActiveOrder, req.params.id],
        function (updateErr) {
          if (updateErr) return res.status(500).json({ error: updateErr.message });
          res.json({
            id: Number(req.params.id),
            table_number: nextNumber,
            seats: nextSeats,
            floor: nextFloor,
            status: nextStatus,
            active_order_id: nextActiveOrder
          });
        }
      );
    });
  });

  // --- PAYMENT METHODS ---
  router.get('/payment-methods', (req, res) => {
    db.all('SELECT * FROM payment_methods', [], (err, rows) => {
      if (err) return res.status(500).json({ error: err.message });
      res.json(rows);
    });
  });

  router.put('/payment-methods/:id', authenticateJWT, authorizeRoles('manager'), (req, res) => {
    const { enabled, upi_id } = req.body || {};
    db.run(
      `UPDATE payment_methods SET enabled = ?, upi_id = ? WHERE id = ?`,
      [enabled ? 1 : 0, upi_id || null, req.params.id],
      function (err) {
        if (err) return res.status(500).json({ error: err.message });
        if (this.changes === 0) return res.status(404).json({ error: 'Payment method not found' });
        res.json({ id: Number(req.params.id), enabled: enabled ? 1 : 0, upi_id: upi_id || null });
      }
    );
  });

  // --- COUPONS & PROMOTIONS ---
  router.get('/coupons', authenticateJWT, authorizeRoles('manager'), (req, res) => {
    db.all('SELECT * FROM coupons', [], (err, rows) => {
      if (err) return res.status(500).json({ error: err.message });
      res.json(rows);
    });
  });

  router.post('/coupons', authenticateJWT, authorizeRoles('manager'), (req, res) => {
    const { code, discount_type, value } = req.body || {};
    if (!code || typeof code !== 'string' || !code.trim()) {
      return res.status(400).json({ error: 'Coupon code is required' });
    }
    if (!VALID_DISCOUNT_TYPES.has(discount_type)) {
      return res.status(400).json({ error: 'discount_type must be "percent" or "fixed"' });
    }
    const parsedValue = Number(value);
    if (!Number.isFinite(parsedValue) || parsedValue <= 0 || (discount_type === 'percent' && parsedValue > 100)) {
      return res.status(400).json({ error: 'Invalid coupon discount value' });
    }

    const cleanCode = code.trim().toUpperCase();
    db.run(
      `INSERT INTO coupons (code, discount_type, value, active) VALUES (?, ?, ?, 1)`,
      [cleanCode, discount_type, parsedValue],
      function (err) {
        if (err) {
          if (err.message.includes('UNIQUE')) {
            return res.status(400).json({ error: 'Coupon code already exists' });
          }
          return res.status(500).json({ error: err.message });
        }
        res.status(201).json({ id: this.lastID, code: cleanCode, discount_type, value: parsedValue, active: 1 });
      }
    );
  });

  router.get('/coupons/validate/:code', (req, res) => {
    const cleanCode = String(req.params.code || '').trim().toUpperCase();
    db.get('SELECT * FROM coupons WHERE UPPER(code) = ? AND active = 1', [cleanCode], (err, row) => {
      if (err) return res.status(500).json({ error: err.message });
      if (!row) return res.status(404).json({ error: 'Invalid or inactive coupon code' });
      res.json(row);
    });
  });

  // Cashiers need to read active promotions during checkout!
  router.get('/promotions', authenticateJWT, authorizeRoles('manager', 'cashier'), (req, res) => {
    db.all('SELECT * FROM promotions', [], (err, rows) => {
      if (err) return res.status(500).json({ error: err.message });
      res.json(rows);
    });
  });

  router.post('/promotions', authenticateJWT, authorizeRoles('manager'), (req, res) => {
    const { name, type, min_qty, min_amount, discount_type, value, product_id } = req.body || {};
    if (!name || typeof name !== 'string' || !name.trim()) {
      return res.status(400).json({ error: 'Promotion name is required' });
    }
    if (!VALID_PROMO_TYPES.has(type)) {
      return res.status(400).json({ error: 'Promotion type must be "product" or "order"' });
    }
    if (!VALID_DISCOUNT_TYPES.has(discount_type)) {
      return res.status(400).json({ error: 'discount_type must be "percent" or "fixed"' });
    }
    const parsedValue = Number(value);
    if (!Number.isFinite(parsedValue) || parsedValue <= 0 || (discount_type === 'percent' && parsedValue > 100)) {
      return res.status(400).json({ error: 'Invalid promotion discount value' });
    }

    const parsedMinQty = Math.max(0, Math.floor(Number(min_qty) || 0));
    const parsedMinAmount = Math.max(0, Number(min_amount) || 0.0);
    const parsedProductId = type === 'product' && product_id ? Number(product_id) : null;

    db.run(
      `INSERT INTO promotions (name, type, min_qty, min_amount, discount_type, value, product_id, active) VALUES (?, ?, ?, ?, ?, ?, ?, 1)`,
      [name.trim(), type, parsedMinQty, parsedMinAmount, discount_type, parsedValue, parsedProductId],
      function (err) {
        if (err) return res.status(500).json({ error: err.message });
        res.status(201).json({
          id: this.lastID,
          name: name.trim(),
          type,
          min_qty: parsedMinQty,
          min_amount: parsedMinAmount,
          discount_type,
          value: parsedValue,
          product_id: parsedProductId,
          active: 1
        });
      }
    );
  });

  router.put('/promotions/:id', authenticateJWT, authorizeRoles('manager'), (req, res) => {
    const { active } = req.body || {};
    db.run(
      `UPDATE promotions SET active = ? WHERE id = ?`,
      [active ? 1 : 0, req.params.id],
      function (err) {
        if (err) return res.status(500).json({ error: err.message });
        if (this.changes === 0) return res.status(404).json({ error: 'Promotion not found' });
        res.json({ id: Number(req.params.id), active: active ? 1 : 0 });
      }
    );
  });

  // --- CUSTOMERS ---
  router.get('/customers', authenticateJWT, authorizeRoles('manager', 'cashier'), (req, res) => {
    db.all('SELECT * FROM customers', [], (err, rows) => {
      if (err) return res.status(500).json({ error: err.message });
      res.json(rows);
    });
  });

  router.post('/customers', authenticateJWT, authorizeRoles('manager', 'cashier'), (req, res) => {
    const { name, email, phone } = req.body || {};
    if (!name || typeof name !== 'string' || !name.trim()) {
      return res.status(400).json({ error: 'Customer name is required' });
    }
    if (!email || typeof email !== 'string' || !email.includes('@')) {
      return res.status(400).json({ error: 'Valid customer email is required' });
    }
    db.run(
      `INSERT INTO customers (name, email, phone, loyalty_points) VALUES (?, ?, ?, 0)`,
      [name.trim(), email.trim().toLowerCase(), phone || null],
      function (err) {
        if (err) {
          if (err.message.includes('UNIQUE')) {
            return res.status(400).json({ error: 'A customer with this email already exists' });
          }
          return res.status(500).json({ error: err.message });
        }
        res.status(201).json({
          id: this.lastID,
          name: name.trim(),
          email: email.trim().toLowerCase(),
          phone: phone || null,
          loyalty_points: 0
        });
      }
    );
  });

  // --- CUSTOMERS CRM ---
  router.get('/customers/crm', authenticateJWT, authorizeRoles('manager'), (req, res) => {
    db.all(
      `SELECT c.*,
              COALESCE(SUM(o.total), 0) AS total_spent,
              COUNT(o.id) AS visit_count,
              MAX(o.created_at) AS last_visit
       FROM customers c
       LEFT JOIN orders o ON c.id = o.customer_id AND o.payment_status = 'Paid'
       GROUP BY c.id
       ORDER BY total_spent DESC`,
      [],
      (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json(rows);
      }
    );
  });

  router.get('/customers/crm/:id', authenticateJWT, authorizeRoles('manager'), (req, res) => {
    const customerId = req.params.id;
    db.get(
      `SELECT c.*,
              COALESCE(SUM(o.total), 0) AS total_spent,
              COUNT(o.id) AS visit_count,
              MAX(o.created_at) AS last_visit
       FROM customers c
       LEFT JOIN orders o ON c.id = o.customer_id AND o.payment_status = 'Paid'
       WHERE c.id = ?
       GROUP BY c.id`,
      [customerId],
      (err, customerInfo) => {
        if (err) return res.status(500).json({ error: err.message });
        if (!customerInfo) return res.status(404).json({ error: 'Customer not found' });

        db.all(
          `SELECT id, total, subtotal, tax, discount_amount, status, payment_status, created_at, payment_method, coupon_code, note
           FROM orders
           WHERE customer_id = ?
           ORDER BY id DESC`,
          [customerId],
          (orderErr, orderRows) => {
            if (orderErr) return res.status(500).json({ error: orderErr.message });

            db.all(
              `SELECT oi.*
               FROM order_items oi
               JOIN orders o ON oi.order_id = o.id
               WHERE o.customer_id = ?`,
              [customerId],
              (itemErr, itemRows) => {
                if (itemErr) return res.status(500).json({ error: itemErr.message });

                const itemsByOrderId = {};
                (itemRows || []).forEach((item) => {
                  if (!itemsByOrderId[item.order_id]) {
                    itemsByOrderId[item.order_id] = [];
                  }
                  itemsByOrderId[item.order_id].push({
                    name: item.name,
                    price: item.price,
                    quantity: item.quantity
                  });
                });

                const orders = (orderRows || []).map((o) => ({
                  ...o,
                  items: itemsByOrderId[o.id] || []
                }));

                res.json({
                  ...customerInfo,
                  orders
                });
              }
            );
          }
        );
      }
    );
  });

  // --- EMPLOYEES ---
  router.get('/employees', authenticateJWT, authorizeRoles('manager'), (req, res) => {
    db.all('SELECT id, name, username, role, archived FROM users', [], (err, rows) => {
      if (err) return res.status(500).json({ error: err.message });
      res.json(rows);
    });
  });

  router.post('/employees', authenticateJWT, authorizeRoles('manager'), (req, res) => {
    const { name, username, password, role } = req.body || {};
    if (!name || typeof name !== 'string' || !name.trim()) {
      return res.status(400).json({ error: 'Employee name is required' });
    }
    if (!username || typeof username !== 'string' || !username.trim()) {
      return res.status(400).json({ error: 'Username is required' });
    }
    if (!password || typeof password !== 'string' || password.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters long' });
    }
    if (!VALID_ROLES.has(role)) {
      return res.status(400).json({ error: 'Invalid role' });
    }

    const hashedPassword = bcrypt.hashSync(password, 10);
    db.run(
      `INSERT INTO users (name, username, password, role, archived) VALUES (?, ?, ?, ?, 0)`,
      [name.trim(), username.trim(), hashedPassword, role],
      function (err) {
        if (err) {
          if (err.message.includes('UNIQUE')) {
            return res.status(400).json({ error: 'Username already exists' });
          }
          return res.status(500).json({ error: err.message });
        }
        res.status(201).json({ id: this.lastID, name: name.trim(), username: username.trim(), role, archived: 0 });
      }
    );
  });

  router.put('/employees/:id', authenticateJWT, authorizeRoles('manager'), (req, res) => {
    const { password, archived, role } = req.body || {};
    if (password !== undefined && (typeof password !== 'string' || password.length < 6)) {
      return res.status(400).json({ error: 'Password must be at least 6 characters long' });
    }
    if (role !== undefined && !VALID_ROLES.has(role)) {
      return res.status(400).json({ error: 'Invalid role' });
    }

    db.get('SELECT username FROM users WHERE id = ?', [req.params.id], (err, userRow) => {
      if (err || !userRow) return res.status(404).json({ error: 'User not found' });
      const targetUsername = userRow.username;

      db.serialize(() => {
        if (password) {
          const hashedPassword = bcrypt.hashSync(password, 10);
          db.run(`UPDATE users SET password = ? WHERE id = ?`, [hashedPassword, req.params.id]);
        }
        if (archived !== undefined) {
          db.run(`UPDATE users SET archived = ? WHERE id = ?`, [archived ? 1 : 0, req.params.id]);
        }
        if (role) {
          db.run(`UPDATE users SET role = ? WHERE id = ?`, [role, req.params.id]);
        }

        if (activeSockets) {
          for (const [, s] of activeSockets.entries()) {
            if (s.user && s.user.username === targetUsername) {
              s.emit('force_logout', {
                message: 'Your account status or password has been updated by an administrator.'
              });
              s.disconnect(true);
            }
          }
        }

        res.json({ success: true });
      });
    });
  });

  router.delete('/employees/:id', authenticateJWT, authorizeRoles('manager'), (req, res) => {
    db.run(`DELETE FROM users WHERE id = ?`, [req.params.id], function (err) {
      if (err) return res.status(500).json({ error: err.message });
      res.json({ success: true });
    });
  });

  // --- DASHBOARD STATISTICS ---
  router.get('/dashboard/stats', authenticateJWT, authorizeRoles('manager'), (req, res) => {
    const today = new Date().toISOString().split('T')[0];

    const current = new Date();
    const utcYear = current.getUTCFullYear();
    const utcMonth = current.getUTCMonth();
    const utcDate = current.getUTCDate();
    const utcDay = current.getUTCDay();

    const dayDiff = utcDay === 0 ? -6 : 1 - utcDay;
    const mondayUTC = new Date(Date.UTC(utcYear, utcMonth, utcDate + dayDiff, 0, 0, 0, 0));
    const mondayStr = mondayUTC.toISOString();

    db.all(
      `SELECT substr(created_at, 1, 10) as order_date, SUM(total) as daily_total
       FROM orders
       WHERE payment_status = 'Paid' AND created_at >= ?
       GROUP BY order_date`,
      [mondayStr],
      (err, weeklyRows) => {
        if (err) return res.status(500).json({ error: err.message });

        const weekDays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
        const weeklySales = weekDays.map((dayName, index) => {
          const d = new Date(mondayUTC);
          d.setUTCDate(mondayUTC.getUTCDate() + index);
          const dateStr = d.toISOString().split('T')[0];
          const row = weeklyRows ? weeklyRows.find((r) => r.order_date === dateStr) : null;
          return {
            day: dayName,
            total: row ? row.daily_total : 0.0
          };
        });

        const sendResponse = (baseData) => {
          db.all(
            `SELECT p.category, SUM(oi.price * oi.quantity) as total_revenue
             FROM order_items oi
             JOIN products p ON oi.name = p.name
             JOIN orders o ON oi.order_id = o.id
             WHERE o.payment_status = 'Paid'
             GROUP BY p.category`,
            [],
            (catErr, catRows) => {
              if (catErr) console.error(catErr);
              db.all(
                `SELECT table_id, COUNT(*) as bookings
                 FROM orders
                 WHERE table_id IS NOT NULL AND payment_status = 'Paid'
                 GROUP BY table_id`,
                [],
                (tblErr, tblRows) => {
                  if (tblErr) console.error(tblErr);
                  res.json({
                    ...baseData,
                    categorySales: catRows || [],
                    tablePopularity: tblRows || []
                  });
                }
              );
            }
          );
        };

        db.all(
          `SELECT * FROM orders WHERE payment_status = 'Paid' AND created_at LIKE ?`,
          [`${today}%`],
          (ordersErr, ordersRows) => {
            if (ordersErr) return res.status(500).json({ error: ordersErr.message });
            const todaySales = ordersRows.reduce((sum, o) => sum + o.total, 0.0);
            const ordersToday = ordersRows.length;

            if (ordersRows.length === 0) {
              db.all(`SELECT * FROM products WHERE stock <= 10`, [], (stockErr, stockRows) => {
                if (stockErr) return res.status(500).json({ error: stockErr.message });
                sendResponse({
                  todaySales: 0,
                  ordersToday: 0,
                  topProduct: { name: 'None', count: 0 },
                  stockAlerts: stockRows,
                  weeklySales
                });
              });
              return;
            }

            const orderIds = ordersRows.map((o) => o.id);
            const placeholders = orderIds.map(() => '?').join(',');

            db.all(
              `SELECT name, quantity FROM order_items WHERE order_id IN (${placeholders})`,
              orderIds,
              (itemsErr, itemsRows) => {
                if (itemsErr) return res.status(500).json({ error: itemsErr.message });

                const productCounts = {};
                if (itemsRows) {
                  itemsRows.forEach((item) => {
                    productCounts[item.name] = (productCounts[item.name] || 0) + item.quantity;
                  });
                }

                let topProduct = { name: 'None', count: 0 };
                Object.entries(productCounts).forEach(([name, count]) => {
                  if (count > topProduct.count) {
                    topProduct = { name, count };
                  }
                });

                db.all(`SELECT * FROM products WHERE stock <= 10`, [], (stockErr, stockRows) => {
                  if (stockErr) return res.status(500).json({ error: stockErr.message });
                  sendResponse({
                    todaySales,
                    ordersToday,
                    topProduct,
                    stockAlerts: stockRows,
                    weeklySales
                  });
                });
              }
            );
          }
        );
      }
    );
  });

  // --- REPORTING & ANALYTICS (fully parameterized) ---
  router.post('/reports/dashboard', authenticateJWT, authorizeRoles('manager'), (req, res) => {
    const { period, sessionId, productId } = req.body || {};

    const conditions = ["payment_status = 'Paid'"];
    const params = [];
    const today = new Date().toISOString().split('T')[0];

    if (period === 'Today') {
      conditions.push('created_at LIKE ?');
      params.push(`${today}%`);
    } else if (period === 'This Week') {
      const oneWeekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
      conditions.push('created_at >= ?');
      params.push(oneWeekAgo);
    } else if (period === 'This Month') {
      const currentMonth = today.slice(0, 7);
      conditions.push('created_at LIKE ?');
      params.push(`${currentMonth}%`);
    }

    if (sessionId) {
      conditions.push('session_id = ?');
      params.push(sessionId);
    }

    const query = `SELECT * FROM orders WHERE ${conditions.join(' AND ')}`;

    db.all(query, params, (err, ordersRows) => {
      if (err) return res.status(500).json({ error: err.message });

      if (!ordersRows || ordersRows.length === 0) {
        return res.json({
          totalOrders: 0,
          revenue: 0,
          avgOrderValue: 0,
          topOrders: [],
          topProducts: []
        });
      }

      const orderIds = ordersRows.map((o) => o.id);
      const placeholders = orderIds.map(() => '?').join(',');

      db.all(`SELECT * FROM order_items WHERE order_id IN (${placeholders})`, orderIds, (itemsErr, itemsRows) => {
        if (itemsErr) return res.status(500).json({ error: itemsErr.message });

        const itemsByOrderId = {};
        (itemsRows || []).forEach((item) => {
          if (!itemsByOrderId[item.order_id]) {
            itemsByOrderId[item.order_id] = [];
          }
          itemsByOrderId[item.order_id].push({
            name: item.name,
            price: item.price,
            quantity: item.quantity
          });
        });

        const formattedRows = ordersRows.map((o) => ({
          ...o,
          items: itemsByOrderId[o.id] || []
        }));

        let filteredOrders = formattedRows;
        if (productId) {
          filteredOrders = formattedRows.filter((order) =>
            order.items.some((item) => item.name === productId)
          );
        }

        const totalOrders = filteredOrders.length;
        const revenue = filteredOrders.reduce((sum, o) => sum + o.total, 0.0);
        const avgOrderValue = totalOrders > 0 ? revenue / totalOrders : 0.0;

        const productSales = {};
        filteredOrders.forEach((order) => {
          order.items.forEach((item) => {
            if (!productSales[item.name]) {
              productSales[item.name] = { quantity: 0, revenue: 0.0 };
            }
            productSales[item.name].quantity += item.quantity;
            productSales[item.name].revenue += item.price * item.quantity;
          });
        });

        const topProducts = Object.entries(productSales)
          .map(([name, data]) => ({
            name,
            quantitySold: data.quantity,
            revenue: data.revenue
          }))
          .sort((a, b) => b.revenue - a.revenue);

        res.json({
          totalOrders,
          revenue,
          avgOrderValue,
          topOrders: filteredOrders.sort((a, b) => b.total - a.total).slice(0, 5),
          topProducts: topProducts.slice(0, 5)
        });
      });
    });
  });

  // Simulated Email Receipt (no SMTP configured)
  router.post('/orders/:id/email-receipt', authenticateJWT, authorizeRoles('manager', 'cashier'), (req, res) => {
    const email = req.body?.email;
    if (!email || typeof email !== 'string' || !email.includes('@')) {
      return res.status(400).json({ error: 'Valid email address is required' });
    }
    res.json({
      success: true,
      simulated: true,
      message: `Receipt for order #${req.params.id} queued for ${email.trim()} (simulated - configure SMTP to send real emails)`
    });
  });

  return router;
}

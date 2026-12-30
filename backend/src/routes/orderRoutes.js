import express from 'express';
import jwt from 'jsonwebtoken';
import db from '../../database.js';
import { JWT_SECRET } from '../config.js';
import { authenticateJWT, authorizeRoles } from '../middleware/auth.js';

const router = express.Router();

const VALID_KITCHEN_STAGES = new Set(['To Cook', 'Preparing', 'Completed']);

function getOptionalUser(req) {
  const authHeader = req.headers.authorization;
  if (!authHeader) return null;
  const token = authHeader.startsWith('Bearer ') ? authHeader.split(' ')[1] : authHeader;
  try {
    return jwt.verify(token, JWT_SECRET);
  } catch {
    return null;
  }
}

function validateItems(items) {
  if (!Array.isArray(items) || items.length === 0) {
    return 'Order must contain at least one item';
  }
  for (const item of items) {
    if (!item || typeof item.name !== 'string' || !item.name.trim()) {
      return 'Each item must have a valid name';
    }
    const price = Number(item.price);
    const qty = Number(item.quantity);
    if (!Number.isFinite(price) || price < 0) {
      return `Invalid price for item "${item.name}"`;
    }
    if (!Number.isInteger(qty) || qty <= 0) {
      return `Invalid quantity for item "${item.name}"`;
    }
  }
  return null;
}

function decrementStockAndAlert(io, items) {
  items.forEach((item) => {
    db.run(
      `UPDATE products SET stock = MAX(0, stock - ?) WHERE name = ?`,
      [item.quantity, item.name],
      (updateErr) => {
        if (updateErr) console.error('Stock decrement error:', updateErr);
        db.get(`SELECT name, stock FROM products WHERE name = ?`, [item.name], (err, product) => {
          if (product && product.stock <= 10) {
            io.emit('inventory_alert', { name: product.name, stock: product.stock });
          }
        });
      }
    );
  });
}

function hydrateOrderItems(orderRows, res) {
  if (!orderRows || orderRows.length === 0) {
    return res.json([]);
  }
  const orderIds = orderRows.map((o) => o.id);
  const placeholders = orderIds.map(() => '?').join(',');

  db.all(`SELECT * FROM order_items WHERE order_id IN (${placeholders})`, orderIds, (err, itemRows) => {
    if (err) return res.status(500).json({ error: err.message });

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

    const formatted = orderRows.map((order) => ({
      ...order,
      items: itemsByOrderId[order.id] || []
    }));

    res.json(formatted);
  });
}

export default function (io) {
  // Get orders (manager/cashier only, supports ?limit=N)
  router.get('/orders', authenticateJWT, authorizeRoles('manager', 'cashier'), (req, res) => {
    const rawLimit = req.query.limit ? parseInt(req.query.limit, 10) : null;
    const hasValidLimit = rawLimit && Number.isInteger(rawLimit) && rawLimit > 0 && rawLimit <= 500;
    const sql = hasValidLimit
      ? 'SELECT * FROM orders ORDER BY id DESC LIMIT ?'
      : 'SELECT * FROM orders ORDER BY id DESC';
    const params = hasValidLimit ? [rawLimit] : [];

    db.all(sql, params, (err, orderRows) => {
      if (err) return res.status(500).json({ error: err.message });
      hydrateOrderItems(orderRows, res);
    });
  });

  // Get active kitchen orders (cook/manager/cashier)
  router.get('/orders/kitchen', authenticateJWT, authorizeRoles('manager', 'cook', 'cashier'), (req, res) => {
    db.all(
      "SELECT * FROM orders WHERE status IN ('To Cook', 'Preparing', 'Completed') ORDER BY id DESC",
      [],
      (err, orderRows) => {
        if (err) return res.status(500).json({ error: err.message });
        hydrateOrderItems(orderRows, res);
      }
    );
  });

  // Get single order by ID (fixes CashierTerminal resuming occupied table orders)
  router.get('/orders/:id', authenticateJWT, authorizeRoles('manager', 'cashier', 'cook'), (req, res) => {
    const orderId = req.params.id;
    db.get('SELECT * FROM orders WHERE id = ?', [orderId], (err, order) => {
      if (err) return res.status(500).json({ error: err.message });
      if (!order) return res.status(404).json({ error: 'Order not found' });

      db.all('SELECT name, price, quantity FROM order_items WHERE order_id = ?', [orderId], (itemErr, itemRows) => {
        if (itemErr) return res.status(500).json({ error: itemErr.message });
        res.json({
          ...order,
          items: itemRows || []
        });
      });
    });
  });

  // Create order (supports both authenticated Cashier/Manager and public Self-Service Kiosk)
  router.post('/orders', (req, res) => {
    const optionalUser = getOptionalUser(req);
    const {
      session_id,
      table_id,
      customer_id,
      items,
      subtotal,
      tax,
      discount_amount,
      total,
      status,
      payment_method,
      payment_status,
      coupon_code,
      note,
      redeemed_points
    } = req.body || {};

    const itemError = validateItems(items);
    if (itemError) return res.status(400).json({ error: itemError });

    const parsedSubtotal = Number(subtotal);
    const parsedTax = Number(tax);
    const parsedDiscount = discount_amount !== undefined ? Number(discount_amount) : 0.0;
    const parsedTotal = Number(total);

    if (
      !Number.isFinite(parsedSubtotal) || parsedSubtotal < 0 ||
      !Number.isFinite(parsedTax) || parsedTax < 0 ||
      !Number.isFinite(parsedDiscount) || parsedDiscount < 0 ||
      !Number.isFinite(parsedTotal) || parsedTotal < 0
    ) {
      return res.status(400).json({ error: 'Order financial totals must be non-negative numbers' });
    }

    const safeRedeemedPoints =
      optionalUser && (optionalUser.role === 'manager' || optionalUser.role === 'cashier')
        ? Math.max(0, Math.floor(Number(redeemed_points) || 0))
        : 0;

    const createdAt = new Date().toISOString();
    const targetStatus = status || 'Draft';
    const payStatus = payment_status || (targetStatus === 'Paid' ? 'Paid' : 'Pending');
    const isSettled = targetStatus === 'Paid' || payStatus === 'Paid';
    const cleanNote = typeof note === 'string' && note.trim() ? note.trim() : null;

    // Resolve active open session if caller didn't supply one (e.g. Self-Service Kiosk)
    const resolveSessionId = (cb) => {
      if (session_id) {
        return cb(session_id);
      }
      db.get("SELECT id FROM sessions WHERE status = 'open' ORDER BY id DESC LIMIT 1", [], (err, row) => {
        cb(row ? row.id : null);
      });
    };

    resolveSessionId((resolvedSessionId) => {
      db.serialize(() => {
        db.run('BEGIN TRANSACTION');
        db.run(
          `INSERT INTO orders (session_id, table_id, customer_id, items, subtotal, tax, discount_amount, total, status, payment_method, payment_status, coupon_code, note, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            resolvedSessionId,
            table_id || null,
            customer_id || null,
            '[]',
            parsedSubtotal,
            parsedTax,
            parsedDiscount,
            parsedTotal,
            targetStatus,
            payment_method || null,
            payStatus,
            coupon_code || null,
            cleanNote,
            createdAt
          ],
          function (err) {
            if (err) {
              db.run('ROLLBACK');
              return res.status(500).json({ error: err.message });
            }
            const newOrderId = this.lastID;

            let itemInsertError = null;
            const insertStmt = db.prepare(
              `INSERT INTO order_items (order_id, name, price, quantity) VALUES (?, ?, ?, ?)`
            );

            items.forEach((item) => {
              insertStmt.run([newOrderId, item.name.trim(), Number(item.price), Number(item.quantity)], (runErr) => {
                if (runErr) itemInsertError = runErr;
              });
            });

            insertStmt.finalize(() => {
              if (itemInsertError) {
                db.run('ROLLBACK');
                return res.status(500).json({ error: itemInsertError.message });
              }

              if (table_id) {
                const tableStatus = isSettled ? 'Inactive' : 'Active';
                const linkedOrderId = isSettled ? null : newOrderId;
                db.run(
                  `UPDATE tables SET status = ?, active_order_id = ? WHERE id = ?`,
                  [tableStatus, linkedOrderId, table_id],
                  (tableErr) => {
                    if (tableErr) console.error('Table sync error:', tableErr);
                  }
                );
              }

              if (isSettled) {
                decrementStockAndAlert(io, items);
              }

              if (customer_id && isSettled) {
                const pointsEarned = Math.floor(parsedTotal / 10);
                db.run(
                  `UPDATE customers SET loyalty_points = MAX(0, loyalty_points - ? + ?) WHERE id = ?`,
                  [safeRedeemedPoints, pointsEarned, customer_id],
                  (loyaltyErr) => {
                    if (loyaltyErr) console.error('Loyalty points update error:', loyaltyErr);
                  }
                );
              }

              db.run('COMMIT', (commitErr) => {
                if (commitErr) {
                  db.run('ROLLBACK');
                  return res.status(500).json({ error: commitErr.message });
                }

                const createdOrder = {
                  id: newOrderId,
                  session_id: resolvedSessionId,
                  table_id: table_id || null,
                  customer_id: customer_id || null,
                  items: items.map((i) => ({ name: i.name.trim(), price: Number(i.price), quantity: Number(i.quantity) })),
                  subtotal: parsedSubtotal,
                  tax: parsedTax,
                  discount_amount: parsedDiscount,
                  total: parsedTotal,
                  status: targetStatus,
                  payment_method: payment_method || null,
                  payment_status: payStatus,
                  coupon_code: coupon_code || null,
                  note: cleanNote,
                  created_at: createdAt
                };

                io.emit('new_order', createdOrder);
                res.status(201).json(createdOrder);
              });
            });
          }
        );
      });
    });
  });

  // Update Order status / Edit Order (returns full updated order object)
  router.put('/orders/:id', authenticateJWT, authorizeRoles('manager', 'cashier'), (req, res) => {
    const {
      status,
      items,
      subtotal,
      tax,
      discount_amount,
      total,
      payment_method,
      payment_status,
      coupon_code,
      note,
      redeemed_points,
      customer_id
    } = req.body || {};
    const id = req.params.id;
    const safeRedeemedPoints = Math.max(0, Math.floor(Number(redeemed_points) || 0));

    if (items) {
      const itemError = validateItems(items);
      if (itemError) return res.status(400).json({ error: itemError });

      const parsedSubtotal = Number(subtotal);
      const parsedTax = Number(tax);
      const parsedDiscount = discount_amount !== undefined ? Number(discount_amount) : 0.0;
      const parsedTotal = Number(total);

      if (
        !Number.isFinite(parsedSubtotal) || parsedSubtotal < 0 ||
        !Number.isFinite(parsedTax) || parsedTax < 0 ||
        !Number.isFinite(parsedDiscount) || parsedDiscount < 0 ||
        !Number.isFinite(parsedTotal) || parsedTotal < 0
      ) {
        return res.status(400).json({ error: 'Order financial totals must be non-negative numbers' });
      }

      db.serialize(() => {
        db.run('BEGIN TRANSACTION');
        db.get(`SELECT * FROM orders WHERE id = ?`, [id], (findErr, oldOrder) => {
          if (findErr) {
            db.run('ROLLBACK');
            return res.status(500).json({ error: findErr.message });
          }
          if (!oldOrder) {
            db.run('ROLLBACK');
            return res.status(404).json({ error: 'Order not found' });
          }

          const targetStatus = status || oldOrder.status;
          const targetPayStatus = payment_status || (status === 'Paid' ? 'Paid' : oldOrder.payment_status);
          const targetPaymentMethod = payment_method !== undefined ? payment_method : oldOrder.payment_method;
          const targetCoupon = coupon_code !== undefined ? coupon_code : oldOrder.coupon_code;
          const targetCustomer = customer_id !== undefined ? customer_id : oldOrder.customer_id;
          const targetNote = note !== undefined ? (typeof note === 'string' && note.trim() ? note.trim() : null) : oldOrder.note;
          const wasPaid = oldOrder.status === 'Paid' || oldOrder.payment_status === 'Paid';
          const isSettled = targetStatus === 'Paid' || targetPayStatus === 'Paid';

          db.run(
            `UPDATE orders SET subtotal = ?, tax = ?, discount_amount = ?, total = ?, status = ?, payment_method = ?, payment_status = ?, coupon_code = ?, note = ?, customer_id = ? WHERE id = ?`,
            [
              parsedSubtotal,
              parsedTax,
              parsedDiscount,
              parsedTotal,
              targetStatus,
              targetPaymentMethod,
              targetPayStatus,
              targetCoupon,
              targetNote,
              targetCustomer || null,
              id
            ],
            function (err) {
              if (err) {
                db.run('ROLLBACK');
                return res.status(500).json({ error: err.message });
              }

              db.run(`DELETE FROM order_items WHERE order_id = ?`, [id], (delErr) => {
                if (delErr) {
                  db.run('ROLLBACK');
                  return res.status(500).json({ error: delErr.message });
                }

                let itemInsertError = null;
                const insertStmt = db.prepare(
                  `INSERT INTO order_items (order_id, name, price, quantity) VALUES (?, ?, ?, ?)`
                );

                items.forEach((item) => {
                  insertStmt.run([id, item.name.trim(), Number(item.price), Number(item.quantity)], (runErr) => {
                    if (runErr) itemInsertError = runErr;
                  });
                });

                insertStmt.finalize(() => {
                  if (itemInsertError) {
                    db.run('ROLLBACK');
                    return res.status(500).json({ error: itemInsertError.message });
                  }

                  if (oldOrder.table_id) {
                    const tableStatus = isSettled ? 'Inactive' : 'Active';
                    const linkedOrderId = isSettled ? null : Number(id);
                    db.run(`UPDATE tables SET status = ?, active_order_id = ? WHERE id = ?`, [
                      tableStatus,
                      linkedOrderId,
                      oldOrder.table_id
                    ]);
                  }

                  // Guard against double stock decrement / double loyalty award
                  if (isSettled && !wasPaid) {
                    decrementStockAndAlert(io, items);

                    if (targetCustomer) {
                      const pointsEarned = Math.floor(parsedTotal / 10);
                      db.run(
                        `UPDATE customers SET loyalty_points = MAX(0, loyalty_points - ? + ?) WHERE id = ?`,
                        [safeRedeemedPoints, pointsEarned, targetCustomer]
                      );
                    }
                  }

                  db.run('COMMIT', (commitErr) => {
                    if (commitErr) {
                      db.run('ROLLBACK');
                      return res.status(500).json({ error: commitErr.message });
                    }

                    const updatedOrder = {
                      id: Number(id),
                      session_id: oldOrder.session_id,
                      table_id: oldOrder.table_id,
                      customer_id: targetCustomer || null,
                      items: items.map((i) => ({ name: i.name.trim(), price: Number(i.price), quantity: Number(i.quantity) })),
                      subtotal: parsedSubtotal,
                      tax: parsedTax,
                      discount_amount: parsedDiscount,
                      total: parsedTotal,
                      status: targetStatus,
                      payment_method: targetPaymentMethod,
                      payment_status: targetPayStatus,
                      coupon_code: targetCoupon,
                      note: targetNote,
                      created_at: oldOrder.created_at
                    };

                    io.emit('order_updated', updatedOrder);
                    res.json(updatedOrder);
                  });
                });
              });
            }
          );
        });
      });
    } else {
      // Basic status / payment update (e.g. Mark Paid in Admin Dashboard)
      db.serialize(() => {
        db.run('BEGIN TRANSACTION');
        db.get(`SELECT * FROM orders WHERE id = ?`, [id], (err, oldOrder) => {
          if (err) {
            db.run('ROLLBACK');
            return res.status(500).json({ error: err.message });
          }
          if (!oldOrder) {
            db.run('ROLLBACK');
            return res.status(404).json({ error: 'Order not found' });
          }

          const targetStatus = status || oldOrder.status;
          const targetPayStatus = payment_status || (status === 'Paid' ? 'Paid' : oldOrder.payment_status);
          const targetCoupon = coupon_code !== undefined ? coupon_code : oldOrder.coupon_code;
          const targetCustomer = customer_id !== undefined ? customer_id : oldOrder.customer_id;
          const targetNote = note !== undefined ? (typeof note === 'string' && note.trim() ? note.trim() : null) : oldOrder.note;
          const wasPaid = oldOrder.status === 'Paid' || oldOrder.payment_status === 'Paid';
          const isSettled = targetStatus === 'Paid' || targetPayStatus === 'Paid';

          db.run(
            `UPDATE orders SET status = ?, payment_status = ?, coupon_code = ?, note = ? WHERE id = ?`,
            [targetStatus, targetPayStatus, targetCoupon, targetNote, id],
            function (updateErr) {
              if (updateErr) {
                db.run('ROLLBACK');
                return res.status(500).json({ error: updateErr.message });
              }

              if (oldOrder.table_id) {
                const tableStatus = isSettled ? 'Inactive' : 'Active';
                const linkedOrderId = isSettled ? null : Number(id);
                db.run(`UPDATE tables SET status = ?, active_order_id = ? WHERE id = ?`, [
                  tableStatus,
                  linkedOrderId,
                  oldOrder.table_id
                ]);
              }

              db.all(`SELECT name, price, quantity FROM order_items WHERE order_id = ?`, [id], (itemsErr, itemsRows) => {
                if (isSettled && !wasPaid && itemsRows) {
                  decrementStockAndAlert(io, itemsRows);

                  if (targetCustomer) {
                    const pointsEarned = Math.floor(oldOrder.total / 10);
                    db.run(
                      `UPDATE customers SET loyalty_points = MAX(0, loyalty_points - ? + ?) WHERE id = ?`,
                      [safeRedeemedPoints, pointsEarned, targetCustomer]
                    );
                  }
                }

                db.run('COMMIT', (commitErr) => {
                  if (commitErr) {
                    db.run('ROLLBACK');
                    return res.status(500).json({ error: commitErr.message });
                  }

                  const updatedOrder = {
                    ...oldOrder,
                    id: Number(id),
                    status: targetStatus,
                    payment_status: targetPayStatus,
                    coupon_code: targetCoupon,
                    note: targetNote,
                    items: itemsRows || []
                  };

                  io.emit('order_updated', updatedOrder);
                  res.json(updatedOrder);
                });
              });
            }
          );
        });
      });
    }
  });

  // Send order to Kitchen Display System (sets order status to 'To Cook')
  router.post('/orders/:id/kitchen', authenticateJWT, authorizeRoles('manager', 'cashier'), (req, res) => {
    const { id } = req.params;
    db.get(`SELECT * FROM orders WHERE id = ?`, [id], (findErr, existing) => {
      if (findErr) return res.status(500).json({ error: findErr.message });
      if (!existing) return res.status(404).json({ error: 'Order not found' });

      db.run(`UPDATE orders SET status = 'To Cook' WHERE id = ?`, [id], function (err) {
        if (err) return res.status(500).json({ error: err.message });

        db.all(`SELECT name, price, quantity FROM order_items WHERE order_id = ?`, [id], (itemErr, itemsRows) => {
          const formatted = {
            ...existing,
            status: 'To Cook',
            items: itemsRows || []
          };
          io.emit('kitchen_order', formatted);
          res.json({ success: true, order: formatted });
        });
      });
    });
  });

  // Update order stage in Kitchen (To Cook -> Preparing -> Completed)
  router.put('/orders/:id/kitchen-stage', authenticateJWT, authorizeRoles('manager', 'cook', 'cashier'), (req, res) => {
    const { stage } = req.body || {};
    const { id } = req.params;
    if (!VALID_KITCHEN_STAGES.has(stage)) {
      return res.status(400).json({ error: 'Stage must be one of: To Cook, Preparing, Completed' });
    }
    db.run(`UPDATE orders SET status = ? WHERE id = ?`, [stage, id], function (err) {
      if (err) return res.status(500).json({ error: err.message });
      if (this.changes === 0) return res.status(404).json({ error: 'Order not found' });
      io.emit('kitchen_stage_updated', { id: parseInt(id, 10), stage });
      res.json({ success: true, id: parseInt(id, 10), stage });
    });
  });

  return router;
}

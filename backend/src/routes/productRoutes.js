import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import db from '../../database.js';
import { authenticateJWT, authorizeRoles } from '../middleware/auth.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const router = express.Router();

const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/gif', 'image/webp']);

// Helper to decode base64 images and save to public/images folder
const saveUploadedImage = (name, imageBase64) => {
  if (imageBase64 && typeof imageBase64 === 'string' && imageBase64.startsWith('data:image/')) {
    const matches = imageBase64.match(/^data:([a-zA-Z0-9]+\/[a-zA-Z0-9-.+]+);base64,(.+)$/);
    if (matches && matches.length === 3) {
      const type = matches[1].toLowerCase();
      if (!ALLOWED_IMAGE_MIMES.has(type)) {
        throw new Error('Unsupported image format');
      }
      const data = matches[2];
      const buffer = Buffer.from(data, 'base64');

      let ext = 'png';
      if (type.includes('jpeg') || type.includes('jpg')) ext = 'jpg';
      else if (type.includes('gif')) ext = 'gif';
      else if (type.includes('webp')) ext = 'webp';

      const safeName = (name || 'custom').toLowerCase().replace(/[^a-z0-9]/g, '_').replace(/_+/g, '_').trim();
      const filename = `${safeName || 'custom'}_${Date.now()}.${ext}`;
      const publicImagesDir = path.resolve(__dirname, '../../../frontend/public/images');

      if (!fs.existsSync(publicImagesDir)) {
        fs.mkdirSync(publicImagesDir, { recursive: true });
      }

      fs.writeFileSync(path.join(publicImagesDir, filename), buffer);
      return `/images/${filename}`;
    }
  }
  return imageBase64 || null;
};

// --- CATEGORIES API ---
router.get('/categories', (req, res) => {
  db.all('SELECT * FROM categories', [], (err, rows) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json(rows);
  });
});

router.post('/categories', authenticateJWT, authorizeRoles('manager'), (req, res) => {
  const { name, color } = req.body || {};
  if (!name || typeof name !== 'string' || !name.trim()) {
    return res.status(400).json({ error: 'Category name is required' });
  }
  const safeColor = color && typeof color === 'string' ? color.trim() : '#714B67';

  db.run(
    `INSERT INTO categories (name, color) VALUES (?, ?)`,
    [name.trim(), safeColor],
    function (err) {
      if (err) {
        if (err.message.includes('UNIQUE')) {
          return res.status(400).json({ error: 'Category name already exists' });
        }
        return res.status(500).json({ error: err.message });
      }
      res.status(201).json({ id: this.lastID, name: name.trim(), color: safeColor });
    }
  );
});

router.put('/categories/:id', authenticateJWT, authorizeRoles('manager'), (req, res) => {
  const { name, color } = req.body || {};
  if (!name || typeof name !== 'string' || !name.trim()) {
    return res.status(400).json({ error: 'Category name is required' });
  }
  const safeColor = color && typeof color === 'string' ? color.trim() : '#714B67';

  db.run(
    `UPDATE categories SET name = ?, color = ? WHERE id = ?`,
    [name.trim(), safeColor, req.params.id],
    function (err) {
      if (err) return res.status(500).json({ error: err.message });
      if (this.changes === 0) return res.status(404).json({ error: 'Category not found' });
      res.json({ id: Number(req.params.id), name: name.trim(), color: safeColor });
    }
  );
});

router.delete('/categories/:id', authenticateJWT, authorizeRoles('manager'), (req, res) => {
  db.run(`DELETE FROM categories WHERE id = ?`, [req.params.id], function (err) {
    if (err) return res.status(500).json({ error: err.message });
    res.json({ success: true });
  });
});

// --- PRODUCTS API ---
router.get('/products', (req, res) => {
  db.all('SELECT * FROM products', [], (err, rows) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json(rows);
  });
});

router.post('/products', authenticateJWT, authorizeRoles('manager'), (req, res) => {
  const { name, price, category, image, description, uom, tax, stock } = req.body || {};
  if (!name || typeof name !== 'string' || !name.trim()) {
    return res.status(400).json({ error: 'Product name is required' });
  }
  const parsedPrice = Number(price);
  const parsedTax = tax !== undefined && tax !== '' ? Number(tax) : 8.0;
  const parsedStock = stock !== undefined && stock !== '' ? Number(stock) : 50;

  if (!Number.isFinite(parsedPrice) || parsedPrice < 0) {
    return res.status(400).json({ error: 'Price must be a non-negative number' });
  }
  if (!Number.isFinite(parsedTax) || parsedTax < 0) {
    return res.status(400).json({ error: 'Tax must be a non-negative number' });
  }
  if (!Number.isFinite(parsedStock) || parsedStock < 0) {
    return res.status(400).json({ error: 'Stock must be a non-negative integer' });
  }

  let finalImagePath = null;
  try {
    finalImagePath = saveUploadedImage(name.trim(), image);
  } catch (imgErr) {
    return res.status(400).json({ error: imgErr.message });
  }

  const safeCategory = category && typeof category === 'string' ? category.trim() : 'General';
  const safeUom = uom && typeof uom === 'string' ? uom.trim() : 'pcs';

  db.run(
    `INSERT INTO products (name, price, category, image, description, uom, tax, stock) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [name.trim(), parsedPrice, safeCategory, finalImagePath, description || '', safeUom, parsedTax, Math.floor(parsedStock)],
    function (err) {
      if (err) return res.status(500).json({ error: err.message });
      res.status(201).json({
        id: this.lastID,
        name: name.trim(),
        price: parsedPrice,
        category: safeCategory,
        image: finalImagePath,
        description: description || '',
        uom: safeUom,
        tax: parsedTax,
        stock: Math.floor(parsedStock)
      });
    }
  );
});

router.put('/products/:id', authenticateJWT, authorizeRoles('manager'), (req, res) => {
  const { name, price, category, image, description, uom, tax, stock } = req.body || {};
  if (!name || typeof name !== 'string' || !name.trim()) {
    return res.status(400).json({ error: 'Product name is required' });
  }
  const parsedPrice = Number(price);
  const parsedTax = tax !== undefined && tax !== '' ? Number(tax) : 8.0;
  const parsedStock = stock !== undefined && stock !== '' ? Number(stock) : 50;

  if (!Number.isFinite(parsedPrice) || parsedPrice < 0) {
    return res.status(400).json({ error: 'Price must be a non-negative number' });
  }
  if (!Number.isFinite(parsedTax) || parsedTax < 0) {
    return res.status(400).json({ error: 'Tax must be a non-negative number' });
  }
  if (!Number.isFinite(parsedStock) || parsedStock < 0) {
    return res.status(400).json({ error: 'Stock must be a non-negative integer' });
  }

  let finalImagePath = null;
  try {
    finalImagePath = saveUploadedImage(name.trim(), image);
  } catch (imgErr) {
    return res.status(400).json({ error: imgErr.message });
  }

  const safeCategory = category && typeof category === 'string' ? category.trim() : 'General';
  const safeUom = uom && typeof uom === 'string' ? uom.trim() : 'pcs';

  db.run(
    `UPDATE products SET name = ?, price = ?, category = ?, image = ?, description = ?, uom = ?, tax = ?, stock = ? WHERE id = ?`,
    [name.trim(), parsedPrice, safeCategory, finalImagePath, description || '', safeUom, parsedTax, Math.floor(parsedStock), req.params.id],
    function (err) {
      if (err) return res.status(500).json({ error: err.message });
      if (this.changes === 0) return res.status(404).json({ error: 'Product not found' });
      res.json({
        id: Number(req.params.id),
        name: name.trim(),
        price: parsedPrice,
        category: safeCategory,
        image: finalImagePath,
        description: description || '',
        uom: safeUom,
        tax: parsedTax,
        stock: Math.floor(parsedStock)
      });
    }
  );
});

router.delete('/products/:id', authenticateJWT, authorizeRoles('manager'), (req, res) => {
  db.run(`DELETE FROM products WHERE id = ?`, [req.params.id], function (err) {
    if (err) return res.status(500).json({ error: err.message });
    res.json({ success: true });
  });
});

export default router;

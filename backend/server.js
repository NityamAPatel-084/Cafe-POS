import 'dotenv/config';
import express from 'express';
import http from 'http';
import { Server } from 'socket.io';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import jwt from 'jsonwebtoken';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { dbReady } from './database.js';
import { JWT_SECRET, IS_PRODUCTION, getAllowedOrigins } from './src/config.js';

// Route Imports
import authRoutes from './src/routes/authRoutes.js';
import productRoutes from './src/routes/productRoutes.js';
import sessionRoutes from './src/routes/sessionRoutes.js';
import orderRoutes from './src/routes/orderRoutes.js';
import miscRoutes from './src/routes/miscRoutes.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
if (IS_PRODUCTION) {
  app.set('trust proxy', 1);
}

const allowedOrigins = getAllowedOrigins();
const corsOptions = {
  origin: allowedOrigins,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS']
};

const server = http.createServer(app);
const io = new Server(server, {
  cors: corsOptions
});

app.use(cors(corsOptions));
app.use(express.json({ limit: '10mb' }));

// Static product images
const publicImagesDir = path.join(__dirname, '../frontend/public/images');
const distDir = path.join(__dirname, '../frontend/dist');
if (fs.existsSync(publicImagesDir)) {
  app.use('/images', express.static(publicImagesDir));
}

// Rate limiting for auth endpoints
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many authentication attempts. Please try again later.' }
});

// Socket.io Authentication & Connection Management
const activeSockets = new Map();

io.use((socket, next) => {
  const token = socket.handshake.auth?.token;
  if (!token) {
    return next(new Error('Authentication error: Token required'));
  }
  const cleanToken = token.startsWith('Bearer ') ? token.slice(7) : token;
  jwt.verify(cleanToken, JWT_SECRET, (err, decoded) => {
    if (err) {
      return next(new Error('Authentication error: Invalid or expired token'));
    }
    socket.user = decoded;
    next();
  });
});

io.on('connection', (socket) => {
  console.log(`KDS / POS connection active (${socket.user?.role}):`, socket.id);
  activeSockets.set(socket.id, socket);

  socket.on('disconnect', () => {
    console.log('Connection closed:', socket.id);
    activeSockets.delete(socket.id);
  });
});

// Health Check Endpoint
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', uptime: process.uptime() });
});

// Mounting Router Layer with Dependency Injection
app.use('/api/auth', authLimiter, authRoutes);
app.use('/api', productRoutes);
app.use('/api', sessionRoutes(io));
app.use('/api', orderRoutes(io));
app.use('/api', miscRoutes(io, activeSockets));

// Serve built frontend in production (single-service deploy)
if (fs.existsSync(distDir)) {
  app.use(express.static(distDir));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api') || req.path.startsWith('/socket.io') || req.path.startsWith('/images')) {
      return next();
    }
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

const PORT = process.env.PORT || 3001;
const HOST = process.env.HOST || '0.0.0.0';

dbReady
  .then(() => {
    server.listen(PORT, HOST, () => {
      console.log(`Backend server active on http://localhost:${PORT} (env: ${process.env.NODE_ENV || 'development'})`);
    });
  })
  .catch((err) => {
    console.error('Failed to initialize SQLite database:', err);
    process.exit(1);
  });

export { io, activeSockets };

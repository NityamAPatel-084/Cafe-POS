# Odoo Cafe POS

Full-stack Point of Sale (POS) web application for cafes with real-time Kitchen Display System (KDS), self-service ordering kiosk, floor/table management, coupons & promotions, loyalty points, and manager analytics.

## Tech Stack

- **Frontend:** React 18, Vite, Tailwind CSS, Lucide Icons, Socket.IO Client
- **Backend:** Node.js, Express, Socket.IO, SQLite3, JWT (`bcryptjs`, `express-rate-limit`)

## Features

- **Cashier Terminal (`/cashier`):** Cash register sessions, floor/table plan, active order resumption, kitchen prep notes, automated promotions, coupons, loyalty points redemption/earning, Cash / Digital/Card / UPI QR payments, PDF receipt printing.
- **Kitchen Display System (`/kds`):** Real-time Socket.IO order stream (`To Cook` → `Preparing` → `Completed`), item strike-off, station filters, alert chimes, timer tracking.
- **Self-Service Kiosk (`/self-service`):** Public customer ordering menu with cart, UPI QR / card checkout, receipt printing.
- **Admin Dashboard (`/dashboard`):** Revenue charts, category breakdown, table booking heatmap, product & category CRUD (with image uploads), table floor map, coupons & promotions, payment methods, staff management (including password reset & archiving), shift sales CSV export.

## Default Seeded Accounts

On a fresh database, the backend automatically initializes all tables, default categories, menu products, floor tables, payment methods, and these demo accounts:

| Role | Username | Password |
| :--- | :--- | :--- |
| Manager (Admin) | `admin` | `admin123` |
| Cashier | `cashier` | `cashier123` |
| Kitchen Cook | `cook` | `cook123` |
| Customer | `customer` | `customer123` |

> **Security note:** Change default passwords immediately after deploying to production via **Admin Dashboard → Barista Staff → Reset PW**.

## Environment Variables

Copy `backend/.env.example` to `backend/.env` (or configure in your hosting platform):

```env
NODE_ENV=production
PORT=3001
HOST=0.0.0.0
JWT_SECRET=your-long-random-secret
DB_PATH=pos.db
ALLOWED_ORIGINS=
```

- When serving the built frontend directly from the backend (default production setup), leave `ALLOWED_ORIGINS` empty for same-origin access.
- If hosting frontend separately, set `VITE_API_BASE_URL` on the frontend build and `ALLOWED_ORIGINS` on the backend.

## Local Development

```bash
npm install
npm run install-all
npm run dev
```

- Frontend dev server: `http://localhost:5173` (proxies `/api`, `/images`, and `/socket.io` to backend)
- Backend API server: `http://localhost:3001`
- Health check: `http://localhost:3001/api/health`

## Production Build & Run (Single Service)

```bash
npm run install-all
npm run build
NODE_ENV=production JWT_SECRET="change-me" npm start
```

The backend automatically serves `frontend/dist` and handles SPA routing for all non-API paths.

## Deploy with Docker

```bash
docker build -t cafe-pos .
docker run -p 3001:3001 \
  -e JWT_SECRET="replace-with-strong-secret" \
  -v cafe-pos-data:/data \
  cafe-pos
```

## Deploy on Render

This repo includes a [`render.yaml`](./render.yaml) blueprint configured as a single Node web service with a persistent disk for SQLite (`DB_PATH=/opt/render/project/src/data/pos.db`), auto-generated `JWT_SECRET`, and `/api/health` health check.

1. Push this repo to GitHub (`https://github.com/NityamAPatel-084/Cafe-POS`).
2. In Render, choose **New → Blueprint** and connect the repository.
3. Render will build the frontend, install backend deps, attach the persistent disk, and start the server.

## Helpful Scripts

- `node rebuild_db.js` — Drops and re-seeds the local `backend/pos.db` with clean demo data (local images only).
- `node query_db.js` — Inspects the `users` table in `backend/pos.db`.

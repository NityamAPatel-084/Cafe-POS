# Stage 1: Build Frontend
FROM node:20-alpine AS frontend-builder
WORKDIR /app/frontend
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

# Stage 2: Production Backend + Static Frontend
FROM node:20-alpine AS production
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3001
ENV HOST=0.0.0.0

# Install backend dependencies (sqlite3 native build tools only if needed)
RUN apk add --no-cache python3 make g++
COPY backend/package*.json ./backend/
RUN npm ci --omit=dev --prefix backend
RUN apk del python3 make g++

# Copy backend source
COPY backend/ ./backend/

# Copy built frontend and public images
COPY --from=frontend-builder /app/frontend/dist ./frontend/dist
COPY --from=frontend-builder /app/frontend/public/images ./frontend/public/images

# Create persistent data directory
RUN mkdir -p /data
ENV DB_PATH=/data/pos.db

EXPOSE 3001
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3001/api/health || exit 1

WORKDIR /app/backend
CMD ["node", "server.js"]

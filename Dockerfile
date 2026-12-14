FROM node:20-slim

WORKDIR /app

# Copy package files and install all dependencies (including Vite for frontend build)
COPY package*.json ./
RUN npm install

# Copy application source
COPY . .

# Build Vite React frontend
RUN npm run build

# Hugging Face Spaces default port is 7860
ENV NODE_ENV=production
ENV PORT=7860

EXPOSE 7860

CMD ["node", "server/server.js"]

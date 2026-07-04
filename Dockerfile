# The exporter drives a real headless Chromium via Playwright, so we build on
# Playwright's official image (Chromium + all OS deps preinstalled). The tag must
# match the "playwright" version in package.json.
FROM mcr.microsoft.com/playwright:v1.48.0-jammy

WORKDIR /app

# Install deps first for better layer caching. Skip the postinstall browser
# download — this base image already ships the matching browsers.
COPY package*.json ./
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
RUN npm ci --omit=dev --ignore-scripts

COPY . .

# Render/Railway/Fly inject PORT; default to 4599 locally. app.js binds 0.0.0.0.
ENV NODE_ENV=production
EXPOSE 4599
CMD ["node", "server/app.js"]

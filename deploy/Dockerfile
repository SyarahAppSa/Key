# نسخة العرض المنشورة لمفتاح — خادم واحد يقدّم الواجهة والواجهات البرمجية
FROM node:22-bookworm-slim AS build
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json server/
RUN npm ci
COPY web/package.json web/package-lock.json web/
RUN npm ci --prefix web
COPY . .
RUN npm run build && npm prune --omit=dev && mkdir -p server/node_modules

FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends tesseract-ocr tesseract-ocr-ara tesseract-ocr-eng poppler-utils ca-certificates \
  && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production MIFTAH_DATA_DIR=/data PORT=10000
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/server/package.json server/
COPY --from=build /app/server/dist server/dist
COPY --from=build /app/server/node_modules server/node_modules
COPY --from=build /app/web/dist web/dist
COPY --from=build /app/demo demo
WORKDIR /app/server
EXPOSE 10000
CMD ["node", "--no-warnings=ExperimentalWarning", "dist/index.js"]

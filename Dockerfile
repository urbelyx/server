# Образ ядра. Секретов внутри нет: всё через окружение при запуске.
FROM node:22-alpine AS build
# Повторы загрузки пакетов: на серверах с нестабильной сетью npm ci иначе обрывается.
ENV npm_config_fetch_retries=6 npm_config_fetch_retry_mintimeout=20000 npm_config_fetch_retry_maxtimeout=120000
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build

FROM node:22-alpine
ENV NODE_ENV=production
ENV npm_config_fetch_retries=6 npm_config_fetch_retry_mintimeout=20000 npm_config_fetch_retry_maxtimeout=120000
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY contract ./contract
COPY migrations ./migrations
# Папка фото (том PHOTOS_DIR): владелец — учётка программы, иначе новый том будет только для root.
RUN mkdir -p /var/lib/urbelyx/photos && chown node:node /var/lib/urbelyx/photos
USER node
EXPOSE 3000
CMD ["node", "dist/main.js"]

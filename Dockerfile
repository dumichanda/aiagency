# agency-agent — production image (Node 22, no native deps)
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/node_modules ./node_modules
COPY package.json settings.json ./
COPY src ./src
COPY public ./public
COPY scripts ./scripts
EXPOSE 3333
CMD ["node", "src/index.js"]

FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS deps
WORKDIR /app
COPY package*.json ./
COPY apps/gateway/package.json apps/gateway/
COPY services/booking/package.json services/booking/
COPY services/accounts/package.json services/accounts/
COPY services/catalog/package.json services/catalog/
COPY packages/contracts/package.json packages/contracts/
RUN --mount=type=cache,target=/root/.npm npm ci --ignore-scripts --no-fund --no-audit
FROM deps AS build
COPY . .
RUN npm test && npm prune --offline --omit=dev --ignore-scripts --no-audit
FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/node_modules node_modules
COPY --from=build /app/dist dist
COPY packages/contracts packages/contracts
COPY docs/conception-node/openapi.yaml docs/conception-node/
COPY docs/conception-node/messages.schema.json docs/conception-node/
USER node
FROM runtime AS gateway
CMD ["node","dist/apps/gateway/src/main.js"]
FROM runtime AS booking
CMD ["node","dist/services/booking/src/main.js"]
FROM runtime AS accounts
CMD ["node","dist/services/accounts/src/main.js"]
FROM runtime AS catalog
CMD ["node","dist/services/catalog/src/main.js"]
FROM runtime AS integration
COPY tests/concurrency.cjs tests/
CMD ["node","tests/concurrency.cjs"]

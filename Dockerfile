FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:24-slim
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8787 QALYP_DATA_DIR=/data
WORKDIR /app
COPY --from=build --chown=node:node /app ./
# Mount a volume here. Without one, the keys and the database disappear with the container.
RUN mkdir /data && chown node:node /data
USER node
EXPOSE 8787
HEALTHCHECK --interval=30s --start-period=60s CMD ["node", "-e", "fetch('http://127.0.0.1:'+process.env.PORT+'/api/status').then((r)=>process.exit(r.ok?0:1),()=>process.exit(1))"]
# The setup creates keys on the first start and leaves existing ones alone.
CMD ["sh", "-c", "npm run -s setup && npm run -s serve"]

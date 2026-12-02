FROM node:22-alpine
WORKDIR /app
COPY package.json server.js ./
COPY src ./src
COPY public ./public
# the named volume copies this folder's owner, so the non-root user can write the database
RUN mkdir -p /app/data && chown node:node /app/data
USER node
ENV PORT=8080 DB_PATH=/app/data/dashboard.db
EXPOSE 8080
CMD ["node", "--experimental-sqlite", "server.js"]

# No dependencies: only the two server files go in.
FROM node:24.23.0-alpine@sha256:c20202e30389495313c0525dea9595a486ff2b09dda6bdf40bf95706e2498a54
WORKDIR /app
COPY board.js sim.js ./
RUN mkdir /data && chown node:node /data
USER node
ENV DATA=/data/board.json PORT=8080
EXPOSE 8080
CMD ["node", "board.js"]

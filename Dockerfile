FROM node:24-alpine@sha256:0b019592717d952c939500c73f855a8441f7b6d0b9ad4b4cdcaf086c7de477c4
WORKDIR /app
RUN mkdir data && chown node:node data
COPY --chown=node:node server.mjs seed.mjs ./
COPY --chown=node:node public ./public
USER node
ENV HOST=0.0.0.0 PORT=8080
EXPOSE 8080
CMD ["node", "server.mjs"]

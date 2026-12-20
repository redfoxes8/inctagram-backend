FROM node:22-alpine

ARG port=4517
ARG grpc_port=50055
ARG service=micro-messenger-service

ENV SERVICE=$service
ENV PORT=$port
ENV GRPC_HOST=0.0.0.0
ENV GRPC_PORT=$grpc_port
ENV PNPM_HOME=/home/node/.local/share/pnpm
ENV PATH=$PNPM_HOME:$PATH

RUN corepack enable

USER node
RUN mkdir -p /home/node/dist/${SERVICE}
WORKDIR /home/node/dist/${SERVICE}

COPY --chown=node package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile

COPY --chown=node . .
RUN pnpm run build:${SERVICE}

ENV NODE_ENV=production
EXPOSE ${PORT} ${GRPC_PORT}

CMD ["sh", "-c", "pnpm exec prisma migrate deploy --config apps/micro-messenger-service/src/core/prisma/prisma.config.ts && exec node dist/apps/micro-messenger-service/main"]

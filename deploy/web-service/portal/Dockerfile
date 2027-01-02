# Портал (люди, входы, очередь) и помощник, который запускает места. Один образ, две роли; сборка и запуск — ../README.md.
FROM oven/bun:1.4.4-slim
WORKDIR /app
COPY dist ./
COPY static ./static
RUN mkdir -p /data /run/places && chown bun:bun /data
ENV PORTAL_STATIC=/app/static
USER bun
CMD ["portal.js"]
ENTRYPOINT ["bun", "--smol"]

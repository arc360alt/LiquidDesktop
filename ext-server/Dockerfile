# The LiquidDesktop Addons store. Standard-library Python only: nothing to install.
FROM python:3.12-alpine
RUN adduser -D -H -u 10001 addons && mkdir -p /data && chown addons /data
WORKDIR /app
COPY server.py scanner.py ./
USER addons
ENV PORT=8080 DATA_DIR=/data PYTHONUNBUFFERED=1
VOLUME ["/data"]
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://127.0.0.1:8080/api/health || exit 1
CMD ["python3", "server.py"]

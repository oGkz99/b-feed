FROM node:22-alpine AS web-build
WORKDIR /src/playground
COPY playground/package.json playground/package-lock.json ./
RUN npm ci
COPY playground/ ./
RUN npm run build

FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    BFEED_DATA_DIR=/app/data
WORKDIR /app
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY b_feed/ ./b_feed/
COPY --from=web-build /src/playground/dist ./playground/dist
RUN mkdir -p /app/data && chown 10001:10001 /app/data
USER 10001:10001
EXPOSE 8765
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD python -c "from urllib.request import urlopen; urlopen('http://127.0.0.1:8765/api/status', timeout=3)"
CMD ["python", "-m", "b_feed", "--data-dir", "/app/data", "rss", "--port", "8765"]

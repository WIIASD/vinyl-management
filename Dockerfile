# Stage 1: Typecheck, test, and build React frontend
FROM node:20-alpine AS frontend-build
WORKDIR /frontend

COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci

COPY frontend/ ./
RUN npm run typecheck && npm test && npm run build && npm run build:showcase

# Stage 2: Run backend unit tests at image build time
FROM python:3.12-slim AS backend-test
WORKDIR /backend

COPY backend/pyproject.toml ./
RUN pip install --no-cache-dir ".[dev]"

COPY backend/ ./
RUN python -m pytest -q && touch /tmp/.backend-tests-passed

# Stage 3: Clean production runtime image (no test or dev dependencies)
FROM python:3.12-slim AS runtime
WORKDIR /app

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    DATA_DIR=/data \
    STATIC_DIR=/app/static \
    SHOWCASE_DIST_DIR=/app/showcase-dist

COPY backend/pyproject.toml ./pyproject.toml
RUN pip install --no-cache-dir .

COPY backend/app ./app
COPY --from=frontend-build /frontend/dist ./static
COPY --from=frontend-build /frontend/dist-showcase ./showcase-dist
COPY --from=backend-test /tmp/.backend-tests-passed /tmp/.backend-tests-passed
RUN rm -f /tmp/.backend-tests-passed && mkdir -p /data

EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/api/health', timeout=3)"

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]

# Production Readiness Checklist

Este documento consolida la auditoría técnica y los criterios de aceptación para el despliegue del sistema **Proyecto Fanpage** en entornos de **Staging y Producción**.

---

## 1. Arquitectura y Resiliencia

- [x] **Idempotencia de Publicación**:
  - Toda publicación genera un `idempotencyKey` único determinista basado en el ID de la publicación y la revisión (`${postId}:rev${revision}`).
  - Previene publicaciones duplicadas en Facebook Graph API ante reintentos automáticos de red o reinicios de worker.
- [x] **Máquina de Estados Finita y Concurrencia (CAS)**:
  - Todas las transiciones de estado (`DRAFT`, `SCHEDULED`, `QUEUED`, `PUBLISHING`, `PUBLISHED`, `COMMENT_PENDING`, `COMPLETED`, `PUBLISH_FAILED`, `CANCELLED`) están validadas centralmente en `apps/api/src/posts/state-machine.ts`.
  - Mutaciones concurrentes protegidas por Compare-And-Swap mediante `revision`. Si el usuario cancela un post mientras el worker intenta publicarlo, la condición atómica descarta la ejecución obsoleta.
- [x] **Patrón Transactional Outbox**:
  - Eventos de dominio (`POST_PUBLISH`, `POST_COMMENT`, `POST_CANCEL`, `MEDIA_PROCESS`) se registran atómicamente dentro de la misma transacción de PostgreSQL (`prisma.$transaction`).
  - El componente `OutboxRelay` lee eventos con bloqueo no contencioso (`SELECT ... FOR UPDATE SKIP LOCKED`) y despierta de forma reactiva vía canal Redis Pub/Sub (`outbox:notify`).
  - Auto-sanación de eventos atascados en `PROCESSING` por más de 2 minutos.
- [x] **Pipeline de Media y Transcodificación Robusta**:
  - Validación de streams de vídeo mediante `ffprobe` para rechazar ficheros corruptos o sin vídeo antes de gastar recursos de procesamiento.
  - Transcodificación estandarizada a MP4 (H.264 / AAC) a 30 fps con optimización faststart (moov atom al inicio del archivo).
  - Generación de miniaturas WebP optimizadas con compresión a 1080p máximo.
  - Limpieza segura de temporales en disco y purga de activos pesados de R2 una vez finalizada la publicación en todas las páginas administradas.
- [x] **Auto-Healing y Reconciliador Continuo**:
  - Tarea periódica de reconciliación cada 60 segundos que detecta publicaciones atrasadas, estados ambiguos (`PUBLISH_UNKNOWN`) consultando el feed remoto de Meta, y auto-recupera fallos transitorios de red.

---

## 2. Seguridad y DevSecOps

- [x] **Token Vault Criptográfico (AES-256-GCM)**:
  - Tokens de acceso de Meta y de Pages encriptados con AES-256-GCM, vector de inicialización (IV) de 12 bytes aleatorio por registro y etiqueta de autenticación (auth tag) de 16 bytes.
  - Soporte multi-versión de claves (`ENCRYPTION_KEY_V1`, `ENCRYPTION_KEY_V2`) con rotación en caliente sin caída del servicio (`rotateStoredTokens`).
  - Claves criptográficas nunca expuestas en APIs, DTOs, interfaces de usuario ni logs.
- [x] **Hardening de Cabeceras HTTP (Helmet)**:
  - Strict Content Security Policy (CSP), HSTS con vigencia de 1 año (31,536,000 segundos) y preload, Frameguard DENY (anti-clickjacking), X-Content-Type-Options: nosniff, y Referrer-Policy estricta.
- [x] **Protección contra CSRF y Validación de Origen**:
  - Middleware que valida que las peticiones mutadoras (POST/PUT/PATCH/DELETE) provengan exclusivamente del dominio web configurado (`WEB_URL`), aceptando cabeceras anti-CSRF (`X-Requested-With`, `X-CSRF-Token`) y eximiendo únicamente el callback firmado de Meta.
- [x] **Rate Limiting Distribuido con Redis**:
  - Throttler con backend en Redis utilizando pipeline atómico (`INCR`, `PTTL`, `PEXPIRE`, `PSETEX`) con almacenamiento en memoria de fallback ante indisponibilidad temporal de Redis.
- [x] **Contenedores no privilegiados**:
  - Dockerfiles configurados para ejecutar bajo usuario sin privilegios (`USER node`, UID 1000) y directiva de seguridad `no-new-privileges:true`.

---

## 3. Cumplimiento Meta y Supresión de Datos

- [x] **Verificación Criptográfica de Callbacks de Meta**:
  - Validación de firmas HMAC-SHA256 con tiempo constante (`timingSafeEqual`) utilizando el `META_APP_SECRET`.
- [x] **Mecanismo de Desconexión y Purga de Datos**:
  - Generación de código de confirmación alfanumérico persistente en base de datos (`DataDeletionRequest`).
  - Protección de espacios compartidos: si un usuario pertenece a un espacio con múltiples miembros, solo se revoca su membresía y sus conexiones personales; no se eliminan las publicaciones compartidas.
  - Purga exhaustiva de Cloudflare R2: eliminación atómica de vídeos crudos, vídeos procesados y miniaturas WebP.
  - Página de estado pública en la Web (`/data-deletion/[code]`) para consulta del estado de eliminación por parte del usuario o auditores de Meta.

---

## 4. Observabilidad y Monitoreo

- [x] **Structured Logging en JSON**:
  - Paquete centralizado `@fanpage/logger` que formatea todas las salidas en JSON de una sola línea (NDJSON) compatible con Datadog, Loki, CloudWatch y ELK.
- [x] **Sanitización y Redacción Automática de Secretos**:
  - Supresión recursiva en logs de tokens de acceso, secretos de app, contraseñas, cookies, firmas y cabeceras de autorización.
- [x] **Trazabilidad Distribuida (Request ID / Trace ID)**:
  - Generación y propagación automática de `X-Request-Id` mediante `AsyncLocalStorage`. Todos los logs de la petición HTTP y de los jobs BullMQ llevan correlación contextual.
- [x] **Health Checks Detallados**:
  - `/v1/health/live`: Probe de liveness inmediato para el orquestador.
  - `/v1/health/ready`: Probe de readiness profundo con medición de latencias en milisegundos hacia PostgreSQL (`SELECT 1`) y Redis (`PING`). Retorna HTTP 503 ante fallos.

---

## 5. Infraestructura y Despliegue

- [x] **Dockerfiles Multi-Stage Optimizados**:
  - API, Worker (con FFmpeg/FFprobe incluidos) y Web (Next.js Standalone).
- [x] **Orquestación con Docker Compose**:
  - `docker-compose.prod.yml` con PostgreSQL 17, Redis 7, servicio de migración one-shot `db-migrate`, límites de CPU/RAM y políticas de reinicio.
- [x] **Pipeline de CI/CD en GitHub Actions**:
  - `.github/workflows/ci.yml` con validación en contenedores de servicio para DB y Redis, pruebas unitarias e integración, y comprobación de build Docker.
  - `.github/workflows/deploy.yml` con publicación de imágenes en GitHub Container Registry (`ghcr.io`) y smoke test automatizado con reintentos.

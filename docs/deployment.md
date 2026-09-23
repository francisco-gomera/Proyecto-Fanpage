# Despliegue e Infraestructura

## Opciones de Despliegue

### 1. Despliegue con Docker Compose (Staging / VPS / Producción autónoma)

El proyecto incluye manifiestos Docker multi-stage optimizados para producción con DevSecOps:

- `.dockerignore` en la raíz para mantener contextos de construcción ligeros.
- `apps/api/Dockerfile`: imagen Node.js 22 Slim, usuario no-root (`node`), con dependencias podadas y healthcheck nativo hacia `/v1/health/live`.
- `apps/worker/Dockerfile`: imagen Node.js 22 Slim con binarios de **FFmpeg** y **FFprobe** instalados y verificados en compilación, usuario no-root (`node`).
- `apps/web/Dockerfile`: imagen Next.js Standalone optimizada de tamaño mínimo (~120 MB), usuario no-root (`node`).
- `docker-compose.prod.yml`: orquestación de producción completa:
  - Base de datos **PostgreSQL 17** con volumen persistente y healthcheck.
  - Servidor **Redis 7** con persistencia append-only, política `noeviction` y healthcheck.
  - Contenedor `db-migrate` de ejecución única que aplica `prisma migrate deploy` antes del inicio de API y Worker.
  - `api` y `worker` configurados con límites de recursos (CPU/RAM), política de reinicio `unless-stopped`, y directiva de seguridad `no-new-privileges:true`.
  - `web` levantado con servidor Node Standalone sirviendo la interfaz.

Para levantar el entorno de producción local o en un servidor:

```bash
# 1. Configurar variables de entorno en .env o pasarlas al entorno
cp .env.example .env

# 2. Levantar la pila completa
docker compose -f docker-compose.prod.yml up -d --build
```

### 2. Despliegue Híbrido en la Nube (Vercel + Railway / Render)

- **Web**: Vercel, raíz `apps/web`, variable de entorno `NEXT_PUBLIC_API_URL` apuntando a la API HTTPS.
- **API y Worker**: Desplegados como servicios separados en Railway, Render o AWS ECS / Kubernetes utilizando sus respectivos Dockerfiles.
- **PostgreSQL y Redis**: Servicios administrados persistentes (Neon / AWS RDS / Supabase y Upstash / Redis Cloud). Redis debe utilizar `noeviction`, autenticación y TLS.
- **Almacenamiento**: Cloudflare R2 privado con CORS configurado exclusivamente para el dominio de la Web.

El release ejecuta una sola vez `pnpm --filter @fanpage/database migrate:deploy`. La API y el worker comparten DB, Redis, credenciales de Meta, Token Vault AES-256-GCM y Cloudflare R2. Nunca ejecutar migraciones desde réplicas de la API en paralelo.

## Smoke Test Post-Despliegue

1. **Liveness**: `GET /v1/health/live` devuelve HTTP 200 `{ status: "ok" }`.
2. **Readiness**: `GET /v1/health/ready` devuelve HTTP 200 con estado `up` y latencias en milisegundos para PostgreSQL y Redis.
3. **Autenticación**: Flujo OAuth de Meta completado y páginas sincronizadas.
4. **Media Pipeline**: Subida de vídeo, transcodificación en worker, generación de thumbnail WebP y subida a R2.
5. **Publicación y Comentarios**: Publicación programada e inmediata verificando en Graph API y primer comentario como Page.
6. **Auto-healing**: Verificación del outbox relay y reconciliador de fallos de red.

## Rollback

- Conservar la imagen Docker anterior o el tag de release en el container registry.
- Mantener compatibilidad aditiva en las migraciones de Prisma.
- Para rollback de código: apuntar el despliegue al tag Docker previo.

## Variables de Entorno y Secretos Requeridos en CI/CD

Para el pipeline de GitHub Actions y despliegues en Staging/Producción, configurar en los Secrets del Repositorio (`Settings -> Secrets and variables -> Actions`):

| Secreto / Variable     | Requerido | Descripción                                                       |
| ---------------------- | --------- | ----------------------------------------------------------------- |
| `DATABASE_URL`         | Sí        | URI de conexión PostgreSQL (con SSL en producción).               |
| `REDIS_URL`            | Sí        | URI de conexión Redis (con TLS y auth si está disponible).        |
| `ENCRYPTION_KEY`       | Sí        | Clave hex de 64 caracteres (256 bits) para el TokenVault AES-GCM. |
| `META_APP_ID`          | Sí        | Identificador de aplicación en Meta for Developers.               |
| `META_APP_SECRET`      | Sí        | Clave secreta de la aplicación Meta para OAuth y HMAC.            |
| `R2_ACCOUNT_ID`        | Sí        | Cloudflare Account ID para R2.                                    |
| `R2_ACCESS_KEY_ID`     | Sí        | API Token Access Key ID de Cloudflare R2.                         |
| `R2_SECRET_ACCESS_KEY` | Sí        | API Token Secret Access Key de Cloudflare R2.                     |
| `R2_BUCKET_NAME`       | Sí        | Nombre del bucket R2 (`fanpage-media`).                           |
| `WEB_URL`              | Sí        | URL canónica del frontend (e.g. `https://app.midominio.com`).     |
| `DEPLOY_WEBHOOK_URL`   | Opcional  | Webhook para gatillar redespliegue en Railway, Render o CapRover. |
| `PUBLIC_APP_URL`       | Opcional  | URL pública para la verificación de salud post-despliegue en CI.  |

## Estrategia de CI/CD

El repositorio cuenta con dos flujos de trabajo en GitHub Actions:

1. **`CI` (`.github/workflows/ci.yml`)**:
   - Corre en cada `push` y `pull_request` hacia `main`.
   - Levanta servicios efímeros en containers para PostgreSQL 17 y Redis 7.
   - Ejecuta en paralelo o secuencia: formato, linting, tipado estricto, migraciones de base de datos (`migrate:deploy`), suite completa de pruebas unitarias/integración y compilación de paquetes.
   - Valida la construcción de las imágenes Docker para API, Worker y Web con caché de capas GHA.
2. **`Deploy` (`.github/workflows/deploy.yml`)**:
   - Gatillado automáticamente al mergear en `main` o mediante `workflow_dispatch`.
   - Empaqueta y sube las imágenes a GitHub Container Registry (`ghcr.io`).
   - Gatilla el despliegue y valida que `/v1/health/ready` responda con código 200.

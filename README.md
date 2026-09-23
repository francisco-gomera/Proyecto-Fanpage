# Creando-Historias Fanpage

Monorepo del MVP para conectar Facebook Pages, subir foto o video, programar publicaciones y crear el primer comentario con el Page Access Token.

## Inicio local

Requisitos: Node 22+, pnpm 10, Docker con Compose.

```bash
cp .env.example .env
pnpm install
pnpm db:generate
docker-compose up -d
pnpm db:migrate
pnpm dev
```

Antes de arrancar, completa los secretos de Meta, sesión, cifrado y almacenamiento. Genera la clave con un origen criptográficamente seguro de 32 bytes codificado como base64url. Nunca uses las credenciales locales de LocalStack en producción.

Servicios: web `:3000`, API `:4000`, PostgreSQL `:5432`, Redis `:6379` y S3 local (LocalStack) `:4566`.

## Verificación

```bash
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

La integración real con Meta necesita una app, credenciales, permisos aprobados y una Page controlada. Consulta [docs/meta-integration.md](docs/meta-integration.md).

## Acceso, onboarding y Pages

Facebook se usa como identidad federada: una cuenta interna queda vinculada por el `providerUserId` de Meta, nunca por coincidencia de email. El primer acceso sincroniza todas las Pages administrables y dirige a `/onboarding/pages`, donde debe seleccionarse al menos una Page publicable. Solo las Pages `SELECTED` y con acceso `ACTIVE` aparecen en el composer.

Desde `/pages` se puede resincronizar el inventario completo, activar o desactivar Pages y recuperar Pages que vuelven a estar disponibles. Una Page ausente en una sincronización completa conserva su historial y selección, pero queda en `ACCESS_LOST`. La reconexión de Facebook es una operación autenticada y no puede cambiar la identidad Meta asociada a la sesión.

## Arquitectura de Producción y Estado de Calidad

El proyecto ha completado su modernización integral a través de 11 fases de ingeniería:

| Fase        | Área                               | Estado      | Aspectos Clave Implementados                                                                                                     |
| ----------- | ---------------------------------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------- |
| **Fase 1**  | Baseline y Suite de Calidad        | ✅ Aprobado | 100% tests en verde, Prettier, ESLint, TypeScript estricto.                                                                      |
| **Fase 2**  | BullMQ e Idempotencia              | ✅ Aprobado | Claves de idempotencia deterministas, backoff exponencial, TTLs de limpieza.                                                     |
| **Fase 3**  | Máquina de Estados y Concurrencia  | ✅ Aprobado | Transiciones centralizadas, control de concurrencia optimista con CAS (`revision`).                                              |
| **Fase 4**  | Media Pipeline y Transcodificación | ✅ Aprobado | Validación con `ffprobe`, transcodificación MP4 H.264/AAC, miniaturas WebP, limpieza R2.                                         |
| **Fase 5**  | Transactional Outbox Pattern       | ✅ Aprobado | Tabla `OutboxEvent`, relay `SELECT ... FOR UPDATE SKIP LOCKED`, wakeup vía Redis Pub/Sub.                                        |
| **Fase 6**  | Hardening de Seguridad             | ✅ Aprobado | Token Vault multi-versión AES-256-GCM, rate limiting Redis, Helmet CSP/HSTS, anti-CSRF.                                          |
| **Fase 7**  | Cumplimiento y Supresión Meta      | ✅ Aprobado | Verificación HMAC SHA-256, códigos de confirmación, protección de espacios compartidos, purga R2.                                |
| **Fase 8**  | Observabilidad y Telemetría        | ✅ Aprobado | Paquete `@fanpage/logger`, NDJSON estructurado, redacción de secretos, trazabilidad `X-Request-Id`, health checks con latencias. |
| **Fase 9**  | Contenedores e Infraestructura     | ✅ Aprobado | Dockerfiles multi-stage, usuarios no-root, `docker-compose.prod.yml` con límites de recursos y healthchecks.                     |
| **Fase 10** | CI/CD y Pipeline de Despliegue     | ✅ Aprobado | GitHub Actions con contenedores efímeros (PostgreSQL 17, Redis 7), verificación de migraciones y despliegue automatizado.        |
| **Fase 11** | Production Readiness & Runbook     | ✅ Aprobado | Checklist exhaustivo de producción, runbooks de incidentes, RPO/RTO y sign-off final.                                            |

### Documentación de Referencia

- [docs/production-readiness.md](docs/production-readiness.md): Checklist exhaustivo para puesta en producción.
- [docs/runbook.md](docs/runbook.md): Manual operativo y guías de respuesta a incidentes.
- [docs/deployment.md](docs/deployment.md): Guía de despliegue con Docker Compose y en la nube.
- [docs/meta-integration.md](docs/meta-integration.md): Especificación técnica de integración con Meta Graph API.

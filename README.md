# PagePilot — Facebook Page Publisher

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

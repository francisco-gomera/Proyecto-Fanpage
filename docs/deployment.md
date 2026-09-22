# Despliegue

## Servicios

- Web: Vercel, raíz `apps/web`, `NEXT_PUBLIC_API_URL` apuntando a la API HTTPS.
- API y worker: servicios separados en Railway o Render, construidos desde el monorepo.
- PostgreSQL y Redis persistentes. Redis debe usar `noeviction`, autenticación y TLS si están disponibles.
- Cloudflare R2 privado con CORS limitado al dominio web.

El release ejecuta una sola vez `pnpm --filter @fanpage/database migrate:deploy`. API y worker comparten DB, Redis, Meta, cifrado y storage. No ejecutar migraciones desde cada réplica.

## Smoke test

1. `/v1/health/live` y `/v1/health/ready` responden.
2. Login, sync de Page y subida directa de imagen/video.
3. Programación futura y publicación inmediata.
4. Reinicio del worker y verificación del reconciliador.
5. Fallo simulado del comentario y retry sin duplicar el post.

## Rollback

Mantener la imagen anterior de API/worker y el deployment anterior de Vercel. Las migraciones deben ser aditivas; para un rollback incompatible, restaurar un backup validado en un entorno aislado antes de cambiar tráfico.

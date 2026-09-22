# Integración con Meta

Última revisión intentada: 2026-09-22.

## Estado de verificación

`MANUAL_VERIFICATION_REQUIRED`

El entorno de implementación recibió HTTP 429 al abrir la documentación oficial de Meta. Por esa razón no se fija una versión por suposición: `META_GRAPH_API_VERSION` es obligatoria, se valida con formato `vN.N` y es la única fuente para construir las URLs.

Antes de staging, comprobar en la documentación oficial y registrar aquí la versión seleccionada, fecha, límites y respuesta real de cada endpoint:

- Login for Business: diálogo OAuth con `config_id`, callback exacto, `state` de un solo uso e intercambio server-to-server.
- Inspección: `/{version}/debug_token`; validar `is_valid`, `app_id`, usuario, vencimiento y scopes.
- Pages administrables: `/{version}/me/accounts?fields=id,name,access_token,tasks,picture`.
- Foto: `POST /{page-id}/photos` con Page Access Token.
- Video: `POST /{page-id}/videos` y consulta de `status`; confirmar cuándo usar carga reanudable.
- Comentario: `POST /{object-id}/comments` con el mismo Page Access Token y `pages_manage_engagement`.
- Permalink: consulta de `permalink_url` cuando esté disponible.

Fuentes oficiales: [Pages API](https://developers.facebook.com/documentation/pages-api), [administración de Pages](https://developers.facebook.com/documentation/pages-api/manage-pages), [fotos](https://developers.facebook.com/docs/graph-api/reference/page/photos/), [comentarios](https://developers.facebook.com/docs/graph-api/reference/object/comments/), [Video API](https://developers.facebook.com/documentation/video-api/overview), [publicación de video](https://developers.facebook.com/documentation/video-api/guides/publishing), [permisos](https://developers.facebook.com/docs/permissions/), [changelog](https://developers.facebook.com/docs/graph-api/changelog/).

## Permisos previstos

`pages_show_list`, `pages_read_engagement`, `pages_manage_posts`, `pages_manage_engagement`. Confirmar Advanced Access y App Review para usuarios externos.

## Decisiones implementadas

- R2 para el primer despliegue; LocalStack/S3-compatible local. El bucket es privado y las URLs se generan justo antes de usarse.
- `MetaGraphClient` concentra las rutas de API; el worker implementa el puerto `FacebookPublisher`.
- `appsecret_proof` se añade a llamadas server-to-server.
- Los tokens de usuario y Page usan AES-256-GCM con nonce aleatorio y versión de clave.
- El comentario nunca usa el User Access Token.
- Las respuestas persistidas son mínimas y no contienen tokens ni URLs firmadas.

## Prueba real obligatoria

Ejecutar foto y video en una Page de prueba, confirmar visualmente autoría del comentario, revocar el token y conservar evidencias para App Review. Hasta entonces las fases 7, 8 y 10 no están aceptadas en entorno real.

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
- La identidad de acceso vive en `AuthIdentity(provider, providerUserId)`. El email de Meta es un atributo de perfil y no se usa para fusionar usuarios.
- El mismo callback procesa dos intenciones persistidas en `OAuthState`: `SIGNUP_OR_LOGIN` y `REAUTHORIZE`. La segunda exige sesión y que el identificador Meta coincida con la identidad ya vinculada.
- `/me/accounts` se consume con paginación por cursor hasta agotar `paging.next`. Los cambios se aplican solo después de completar todas las páginas remotas.
- Una sincronización conserva `selectionStatus`, reactiva Pages recuperadas y marca como `ACCESS_LOST` las ausentes sin borrar historial ni tokens cifrados.
- Un índice único parcial sobre `PageSyncRun` impide dos sincronizaciones `RUNNING` para la misma conexión; los locks abandonados caducan después de 15 minutos.

## Flujo de identidad y Pages

```text
Login / reconexión
  -> OAuthState de un solo uso + cookie HttpOnly
  -> callback server-to-server
  -> debug_token (app, usuario, vigencia, scopes)
  -> AuthIdentity / MetaConnection
  -> sincronización paginada de Pages
  -> onboarding (cuenta nueva) o panel (cuenta existente)
```

Los DTO enviados al navegador excluyen User Access Tokens y Page Access Tokens. Exponen únicamente identidad de la Page, estado de selección/acceso, capacidades derivadas y fechas operativas.

### Recuperación de acceso

Ante token vencido o revocado, la conexión queda en `ERROR` y las Pages en `TOKEN_ERROR`. El usuario inicia `POST /v1/facebook/reconnect/start`; una reconexión válida actualiza los tokens cifrados y ejecuta una sincronización completa. Si una Page dejó de aparecer, se muestra como `ACCESS_LOST`; si reaparece, vuelve a `ACTIVE` sin perder su selección previa.

## Prueba real obligatoria

Ejecutar foto y video en una Page de prueba, confirmar visualmente autoría del comentario, revocar el token y conservar evidencias para App Review. Hasta entonces las fases 7, 8 y 10 no están aceptadas en entorno real.

## Integración de Reels con declaración de IA (`video_reels`)

Revisión documental realizada: 2026-12-14.

### Versión y Feature Flag

- La versión de Graph API es configurable mediante `META_GRAPH_API_VERSION` (formato `vN.N`, por defecto `v26.0`, compatible con `v27.0`). Opcionalmente puede sobrescribirse para Reels mediante `META_REELS_GRAPH_API_VERSION`.
- Feature flag `META_AI_REELS_ENABLED` (por defecto activo salvo `'false'`). Si está desactivado, la creación con `isAiGenerated=true` se rechaza claramente en la API y el worker marca los pendientes como `PUBLISH_FAILED` sin hacer fallback a `publishVideo()`.

### Flujo y parámetros verificados en documentación oficial

1. **START** (`POST https://graph.facebook.com/{version}/{page-id}/video_reels`):
   - Parámetros: `upload_phase=start`, `access_token`, `appsecret_proof`.
   - Respuesta: `{ video_id, upload_url }` (donde `upload_url` apunta a `rupload.facebook.com`).
2. **TRANSFER** (`POST {upload_url}` en `rupload.facebook.com`):
   - Autenticación: header `Authorization: OAuth {page_access_token}`. `appsecret_proof` aplica a las llamadas a `graph.facebook.com` (START, Status, FINISH, comentarios, permalink y reconciliación), no a `rupload.facebook.com`.
   - Modo `file_url` (preferido): header `file_url: <URL HTTPS firmada sin bloqueo en robots.txt para facebookexternalhit/1.1 y fuera de CDN Meta>`.
   - Fallback binario en streaming: headers `offset: <bytes_transfered>`, `file_size: <total_bytes>`, `Content-Type: application/octet-stream`, enviando el stream desde R2 sin cargar el archivo completo en memoria.
   - Respuesta: `{ "success": true }`.
3. **Estado de sesión / procesamiento** (`GET /{video_id}?fields=status`):
   - Devuelve `status.uploading_phase` (incluye `status` y `bytes_transfered` para reanudar TRANSFER), `status.processing_phase` y `status.publishing_phase`.
4. **FINISH** (`POST https://graph.facebook.com/{version}/{page-id}/video_reels`):
   - Parámetros: `upload_phase=finish`, `video_id`, `video_state=PUBLISHED`, `description`, y `is_ai_generated=true` **únicamente** cuando `isAiGenerated === true` (se omite cuando es `false`; nunca se envía `false`).
   - Respuesta: `{ "success": true }` (no devuelve `post_id`).
   - Reintento: nunca se repite a ciegas ante fallo de red o 5xx; pasa a `PUBLISH_UNKNOWN` para reconciliación.
5. **Permisos y tareas requeridos**:
   - Token de Page de usuario con tarea `CREATE_CONTENT` (o `MANAGE`/`ADMINISTER`) y permisos `pages_show_list`, `pages_read_engagement`, `pages_manage_posts` (más `pages_manage_engagement` para comentarios).
6. **Identificadores, permalink, comentarios y portada**:
   - `facebookObjectId` guarda el `video_id`.
   - Permalink: `GET /{video_id}?fields=permalink_url` (se intenta consultar también `post_id` cuando esté expuesto; nunca se asume `video_id === post_id`).
   - Comentario automático: `POST /{video_id}/comments` con el Page Access Token (verificar en prueba real en Facebook si `video_id` o `post_id` aplica según la Page).
   - Portada personalizada: `POST /{page-id}/video_reels` no admite `thumb_url` ni parámetro directo de portada (Meta usa `POST /{video_id}/thumbnails` multipart como flujo separado). Por tanto, con `isAiGenerated=true` no se envía `thumb_url` y la UI avisa que la portada personalizada no se aplicará en Reels.
7. **Reconciliación**:
   - `GET /{page-id}/video_reels?fields=id,description,updated_time&limit=25` junto con el `video_id` persistido de START cuando esté disponible.
8. **Requisitos del vídeo y cuota**:
   - Formato `.mp4`, relación `9:16`, duración `3` a `90` segundos, resolución mínima `540×960` px, `24` a `60` fps, H.264/H.265 + AAC.
   - Cuota: máximo `30` Reels por página cada `24` horas (ventana móvil).

### Pendientes de verificación en prueba real controlada (Fase 13)

- Confirmar visualmente en Facebook la etiqueta de información de IA en la publicación real.
- Confirmar si `GET /{video_id}?fields=post_id` devuelve `post_id` para Reels publicados por API y validar `POST /{video_id}/comments` en Page real.
- Confirmar si la URL firmada de R2 es descargada directamente vía `file_url` por `facebookexternalhit/1.1` o si activa el fallback binario.

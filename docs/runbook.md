# Runbook operativo

- Cola atrasada: comprobar worker, Redis y trabajos `reconcile-scheduled-posts`; no reenviar manualmente sin revisar `facebookObjectId`.
- 401/190 de Meta: marcar conexión expirada y pedir reconexión.
- 403/10: revisar permisos y tareas de la Page; no reintentar indefinidamente.
- 429/5xx: respetar backoff y `Retry-After`; vigilar tasa por app/Page.
- Timeout ambiguo al publicar: reconciliar con Meta antes de borrar IDs o reintentar la creación.
- `COMMENT_FAILED`: usar exclusivamente retry-comment. Nunca retry-publish si existe `facebookObjectId`.
- S3: una subida huérfana puede limpiarse solo si no está referenciada por un post activo.
- `PAGE_SYNC_IN_PROGRESS`: ya existe un `PageSyncRun` activo para la conexión. Esperar; el servicio convierte locks de más de 15 minutos en `PAGE_SYNC_STALE_LOCK` antes del siguiente intento.
- `META_TOKEN_INVALID` / Pages `TOKEN_ERROR`: pedir al usuario **Actualizar acceso en Facebook**. No borrar Pages ni crear una cuenta interna nueva.
- Page `ACCESS_LOST`: confirmar que la sincronización completa terminó correctamente. La Page debe conservar historial y `selectionStatus`; solicitar al usuario que revise roles/permisos en Meta y resincronice o reconecte.
- `PAGE_NOT_PUBLISHABLE` en worker: la Page estaba desactivada o perdió acceso entre la programación y la ejecución. No forzar el job ni reutilizar el token almacenado; recuperar acceso y crear/reprogramar de forma explícita.

## Diagnóstico de sincronización

1. Consultar el último `PageSyncRun`: `RUNNING`, `SUCCEEDED` o `FAILED`, con contadores de descubiertas, nuevas, perdidas y restauradas.
2. Si falló una página del cursor de Meta, comprobar `errorCode`; no se marcan Pages ausentes hasta obtener el conjunto remoto completo.
3. Para errores de autenticación, revisar `MetaConnection.status` y `lastValidatedAt`, sin inspeccionar ni registrar ciphertexts.
4. Tras reconectar, confirmar un run `REAUTHORIZE` exitoso y que las Pages recuperadas vuelvan a `ACTIVE`.

Los logs son JSON y deben incluir IDs técnicos, paso y código normalizado; nunca token, cookie, texto privado completo, binario o URL firmada. Alertar por cola sin consumidores, publicaciones vencidas repetidas y fallos de DB/Redis/S3.

Backups: snapshot diario de PostgreSQL, retención definida por el negocio y simulacro periódico de restauración. Documentar RPO/RTO antes de producción.

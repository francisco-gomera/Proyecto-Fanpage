# Runbook operativo

- Cola atrasada: comprobar worker, Redis y trabajos `reconcile-scheduled-posts`; no reenviar manualmente sin revisar `facebookObjectId`.
- 401/190 de Meta: marcar conexión expirada y pedir reconexión.
- 403/10: revisar permisos y tareas de la Page; no reintentar indefinidamente.
- 429/5xx: respetar backoff y `Retry-After`; vigilar tasa por app/Page.
- Timeout ambiguo al publicar: reconciliar con Meta antes de borrar IDs o reintentar la creación.
- `COMMENT_FAILED`: usar exclusivamente retry-comment. Nunca retry-publish si existe `facebookObjectId`.
- S3: una subida huérfana puede limpiarse solo si no está referenciada por un post activo.

Los logs son JSON y deben incluir IDs técnicos, paso y código normalizado; nunca token, cookie, texto privado completo, binario o URL firmada. Alertar por cola sin consumidores, publicaciones vencidas repetidas y fallos de DB/Redis/S3.

Backups: snapshot diario de PostgreSQL, retención definida por el negocio y simulacro periódico de restauración. Documentar RPO/RTO antes de producción.

# Runbook Operacional y Guía de Respuesta a Incidentes

Este runbook proporciona procedimientos técnicos para operadores e ingenieros de guardia encargados de operar la plataforma en staging y producción.

---

## Procedimiento 1: Rotación de Claves Criptográficas del Token Vault

El Token Vault utiliza cifrado autenticado AES-256-GCM. Cuando una política de seguridad o sospecha de compromiso requiera rotar la clave de cifrado:

1. **Generar una nueva clave de 256 bits (64 caracteres hexadecimales)**:
   ```bash
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   ```
2. **Configurar las variables de entorno sin reiniciar el tráfico abruptamente**:
   - Mantener la clave actual como versión previa: `ENCRYPTION_KEY_V1=<clave_anterior>`
   - Configurar la nueva clave como activa: `ENCRYPTION_KEY_V2=<nueva_clave>`
   - Configurar la versión activa: `ACTIVE_ENCRYPTION_VERSION=2`
3. **Ejecutar el script de re-cifrado en lote**:
   ```bash
   # Ejecutar script seguro de rotación de base de datos
   pnpm --filter @fanpage/api exec tsx -e "
     import { PrismaClient } from '@fanpage/database';
     import { TokenVaultService } from './src/crypto/token-vault.service';
     const prisma = new PrismaClient();
     const vault = new TokenVaultService();
     await vault.rotateStoredTokens(prisma);
     await prisma.\$disconnect();
   "
   ```
4. **Validación post-rotación**:
   - Verificar en la base de datos que `encryptionKeyVersion` en las tablas `MetaConnection` y `FacebookPage` tenga el valor `2`.
   - Una vez confirmado, retirar la variable `ENCRYPTION_KEY_V1` de la configuración.

---

## Procedimiento 2: Degradación, Errores y Rate Limiting de Meta Graph API

### Síntomas:

- Errores HTTP 429 (`OAuthException: (#17) User request limit reached` o `(#4) Application request limit reached`).
- Errores HTTP 500/502/503/504 devueltos por los servidores de Facebook Graph API.
- Posts marcados como `PUBLISH_UNKNOWN` o `PUBLISH_FAILED`.

### Acciones:

1. **Verificar el estado del servicio de Meta**:
   - Consultar [Meta for Developers Status](https://metastatus.com/).
2. **Respuesta ante 429 (Límite de cuota alcanzado)**:
   - El sistema aplica backoff exponencial automático con jitter en BullMQ.
   - **NO** forzar reintentos manuales masivos desde la interfaz o la base de datos, ya que empeorará la penalización de cuota de la aplicación.
3. **Reconciliación de publicaciones ambiguas (`PUBLISH_UNKNOWN`)**:
   - El worker reconciliador inspecciona periódicamente el feed de la Page remota mediante `processors.reconcilePost(postId, revision)`.
   - Si la publicación ya existe en Meta, el worker la marca como `PUBLISHED` y extrae el `facebookObjectId` sin volver a publicar.
   - Si tras varios ciclos la publicación no aparece, el reconciliador la marca como `FAILED` con código `META_RECONCILIATION_NOT_FOUND`.

---

## Procedimiento 3: Gestión de Colas Atascadas y Cola de Fallos (DLQ) en BullMQ

### Diagnóstico:

1. Inspeccionar el estado de las colas en Redis:
   ```bash
   # Comprobar número de trabajos activos, demorados o fallidos
   redis-cli -h localhost -p 6379 keys "bull:facebook-publishing:*"
   redis-cli -h localhost -p 6379 zcard "bull:facebook-publishing:failed"
   ```
2. Consultar logs de error estructurados:
   ```bash
   docker logs --tail 200 -f <container_worker_id> | jq 'select(.level=="error")'
   ```

### Recuperación:

1. Si un trabajo falló por un error de token revocado (`META_TOKEN_INVALID` / `190`):
   - El usuario debe reconectar su cuenta de Facebook en `/settings/facebook`.
   - Tras la reconexión exitosa, usar el botón **Reintentar publicación** en el detalle del post.
2. Si un worker se detuvo en medio de la publicación de un vídeo (`PROCESSING_MEDIA`):
   - El reconciliador automático detecta publicaciones atascadas por más de 60 segundos y agenda un trabajo `check-media-processing` con la revisión actual.

---

## Procedimiento 4: Monitoreo y Recuperación del Transactional Outbox Relay

El Outbox Relay procesa eventos en segundo plano desde la tabla `OutboxEvent`.

### Verificación de estado:

```sql
-- Comprobar eventos pendientes o con error
SELECT status, event_type, count(*), min(created_at)
FROM "OutboxEvent"
GROUP BY status, event_type;
```

### Acciones si hay acumulación de eventos `PENDING` o `PROCESSING`:

1. **Canal de notificación Redis**: Si el canal `outbox:notify` falla, el relay sigue consultando cada 1000ms mediante su bucle de polling.
2. **Eventos atascados en `PROCESSING`**: El relay automáticamente devuelve a `PENDING` cualquier evento con más de 2 minutos en `PROCESSING`.
3. **Eventos en `FAILED`**: Revisar el campo `error_message` en la tabla `OutboxEvent`. Tras solucionar el problema de infraestructura (e.g. reinicio de Redis), rearmar los eventos con:
   ```sql
   UPDATE "OutboxEvent"
   SET status = 'PENDING', attempts = 0, next_retry_at = NOW()
   WHERE status = 'FAILED' AND created_at > NOW() - INTERVAL '24 hours';
   ```

---

## Procedimiento 5: Plan de Recuperación ante Desastres (Disaster Recovery)

### Objetivos Operativos:

- **RPO (Recovery Point Objective)**: < 1 hora (mediante snapshots horarios y backups lógicos diarios).
- **RTO (Recovery Time Objective)**: < 30 minutos.

### Copias de seguridad de PostgreSQL:

```bash
# Generar backup lógico consistente con compresión
pg_dump -h localhost -U fanpage -d fanpage -F c -b -v -f "/backups/fanpage_$(date +%Y%m%d_%H%M%S).dump"

# Restauración en caso de emergencia
pg_restore -h localhost -U fanpage -d fanpage -v --clean --if-exists "/backups/fanpage_backup.dump"
```

### Rollback de Migraciones de Base de Datos:

- Las migraciones de Prisma se diseñan de forma aditiva.
- En caso de requerir un rollback de emergencia:
  1. Detener el tráfico hacia la API.
  2. Aplicar el script de migración inverso validado en staging.
  3. Desplegar la imagen de contenedor con el tag previo de Git SHA.

---

## Procedimiento 6: Limpieza y Auditoría de Almacenamiento Cloudflare R2

Para auditar y validar que no existan objetos pesados huérfanos en R2:

1. Los vídeos crudos y procesados se eliminan automáticamente de R2 una vez que todas las publicaciones del lote alcanzan `COMPLETED` o son `CANCELLED`.
2. Las miniaturas WebP (~50 KB) se conservan para alimentar la vista del calendario y el historial.
3. Si una supresión de datos Meta es procesada, todos los activos del usuario/espacio son purgados de R2 de manera irreversible.

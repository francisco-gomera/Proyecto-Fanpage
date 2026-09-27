# Plan de implementaciÃ³n â€” Corregir timeout transaccional al liberar publicaciones despuÃ©s de procesar media

**Proyecto:** `francisco-gomera/Proyecto-Fanpage`  
**Severidad:** P0  
**Ãrea:** Worker / Prisma / Outbox / publicaciÃ³n masiva  
**Objetivo:** evitar que un `MediaAsset` correctamente procesado termine marcado como `FAILED` cuando la finalizaciÃ³n de base de datos tarda demasiado al liberar muchas publicaciones asociadas.

---

# 1. Resumen ejecutivo

El procesamiento fÃ­sico del vÃ­deo ya funciona correctamente y con buen rendimiento usando la nueva estrategia inteligente.

Para un vÃ­deo H.264/AAC de ~15 MB se observÃ³ aproximadamente:

```text
strategy: REMUX
downloadMs: ~2.7s
probeMs: ~1.6s
thumbnailMs: ~3.4s
encodeMs: ~3.5s
uploadMs: ~1.6s
totalMs: ~13s
```

El fallo ocurre **despuÃ©s** de subir correctamente:

```text
processed/video.mp4
processed/thumb.webp
```

cuando el Worker intenta:

```text
MediaAsset -> VALIDATED
+
liberar 74 ScheduledPost
+
crear 74 OutboxEvent
```

dentro de una Ãºnica transacciÃ³n interactiva Prisma.

La funciÃ³n actual `releasePostsForValidatedMedia()` procesa los posts uno por uno:

```text
findMany
â†“
for post:
  updateMany
  â†“
  ensureOutboxEvent
      â†“
      findUnique
      â†“
      update/upsert
```

Con 74 publicaciones esto genera del orden de:

```text
~150â€“220 queries
```

dentro de una transacciÃ³n cuyo timeout efectivo observado fue:

```text
5000 ms
```

El log confirma:

```text
Transaction already closed
timeout was 5000 ms
5031 ms passed
```

DespuÃ©s, el cÃ³digo clasifica incorrectamente ese error de DB como:

```text
MEDIA_PROCESSING_FAILED
```

y termina mostrando en las 74 Pages:

```text
No fue posible preparar el archivo multimedia para publicar.
```

aunque el archivo sÃ­ fue preparado correctamente.

---

# 2. Objetivos de esta implementaciÃ³n

La implementaciÃ³n debe conseguir:

1. Reducir drÃ¡sticamente el nÃºmero de queries en `releasePostsForValidatedMedia()`.
2. Liberar decenas o cientos de publicaciones en operaciones bulk.
3. Crear Outbox events mediante `createMany(..., skipDuplicates: true)`.
4. Preservar CAS por `id + revision + status + facebookObjectId`.
5. No marcar el MediaAsset como `FAILED` por un timeout transaccional posterior al procesamiento fÃ­sico.
6. Poder reintentar la **finalizaciÃ³n DB** sin repetir download/ffprobe/thumbnail/remux/transcode/upload.
7. Mantener idempotencia.
8. Mantener deduplicaciÃ³n del Outbox.
9. Mantener compatibilidad con el flujo actual de BullMQ.
10. AÃ±adir tests que cubran batches de 74, 100 y 500 posts.
11. AÃ±adir observabilidad especÃ­fica para distinguir:

- media processing;
- media finalization;
- post release;
- outbox creation.

12. Permitir recuperar el batch actual fallido sin volver a subir el vÃ­deo.

---

# 3. Archivos principales a revisar/modificar

Prioridad:

```text
packages/database/src/media-publication-gate.ts
packages/database/src/media-publication-gate.test.ts

apps/worker/src/media-processor.ts
apps/worker/src/media-processor.test.ts
apps/worker/src/bootstrap.ts

packages/contracts/*   (solo si se necesita nuevo cÃ³digo de error interno)

apps/api/src/posts/*   (solo si Retry All depende del error actual)

.env.example
docker-compose.prod.yml
README/docs
```

No deberÃ­a ser necesario modificar:

```text
Prisma schema
migrations
BullMQ queue names
ProcessMediaJob shape
storage paths
Meta publisher
```

---

# 4. Problema actual exacto

## 4.1 FinalizaciÃ³n actual

DespuÃ©s de subir `processed/video.mp4`, `MediaProcessor` hace:

```ts
await this.db.$transaction(async (tx) => {
  const res = await tx.mediaAsset.updateMany(...);

  if (res.count === 1) {
    releasedCount =
      await releasePostsForValidatedMedia(
        tx,
        id,
      );
  }
});
```

Esto es correcto conceptualmente:

```text
VALIDATED
+
release posts
+
outbox
```

deben quedar consistentes.

El problema es la implementaciÃ³n de `releasePostsForValidatedMedia()`.

## 4.2 ImplementaciÃ³n actual no escalable

Actualmente:

```ts
const posts =
  await tx.scheduledPost.findMany(...);

for (const post of posts) {
  const changed =
    await tx.scheduledPost.updateMany(...);

  if (changed.count !== 1) continue;

  await ensureOutboxEvent(tx, ...);
}
```

y `ensureOutboxEvent()` internamente hace:

```text
findUnique
+
update o upsert
```

por cada publicaciÃ³n.

Con `N=74`:

```text
1 findMany
+
74 updateMany
+
74 findUnique
+
hasta 74 upsert
```

La cantidad de round-trips crece linealmente.

Esto no debe mantenerse.

---

# 5. Nueva estrategia: bulk release

Cambiar el flujo a:

```text
find candidates
â†“
separar dueNow / future
â†“
bulk CAS update dueNow
â†“
bulk CAS update future
â†“
collect rows realmente actualizados
â†“
bulk create OutboxEvent
```

Objetivo:

```text
74 posts
â†’ ~4â€“8 queries
```

en vez de:

```text
74 posts
â†’ ~150â€“220 queries
```

---

# 6. Preservar CAS correctamente

No hacer un bulk update inseguro como:

```ts
updateMany({
  where: {
    mediaAssetId,
  },
});
```

Eso podrÃ­a pisar cambios concurrentes.

Se debe preservar:

```text
id
revision
facebookObjectId = null
status in WAITING_MEDIA | SCHEDULED | QUEUED
```

La funciÃ³n debe crear una lista de candidatos:

```ts
type ReleaseCandidate = {
  id: string;
  revision: number;
  scheduledFor: Date | null;
};
```

y actualizar Ãºnicamente aquellos que siguen coincidiendo con el snapshot esperado.

---

# 7. OpciÃ³n preferida: `UPDATE ... RETURNING`

Para Postgres, implementar un helper bulk con SQL parametrizado o Prisma `$queryRaw`.

Objetivo:

```sql
UPDATE "ScheduledPost"
SET
  "status" = ...,
  "lastErrorCode" = NULL,
  "lastErrorMessage" = NULL
WHERE
  "id" IN (...)
  AND "facebookObjectId" IS NULL
  AND "status" IN (...)
RETURNING
  "id",
  "revision",
  "scheduledFor";
```

Pero la condiciÃ³n debe preservar revision.

Idealmente usar tuplas:

```text
(id, revision)
```

para que un post con revision cambiada no sea liberado.

Ejemplo conceptual:

```sql
WHERE ("id", "revision") IN (
  ('post-a', 1),
  ('post-b', 3)
)
```

y ademÃ¡s:

```sql
AND "facebookObjectId" IS NULL
AND "status" IN ('WAITING_MEDIA','SCHEDULED','QUEUED')
```

### Requisito

La lista devuelta por `RETURNING` debe ser la fuente de verdad para crear Outbox rows.

Nunca crear Outbox para un post que no ganÃ³ el CAS.

---

# 8. Separar due-now y future

Mantener semÃ¡ntica actual:

```text
publishAt =
  scheduledFor > now
    ? scheduledFor
    : now
```

Particionar:

```ts
const dueNow = candidates.filter(...);
const future = candidates.filter(...);
```

Bulk 1:

```text
dueNow
â†’ status QUEUED
```

Bulk 2:

```text
future
â†’ status SCHEDULED
```

Ambos limpian:

```text
lastErrorCode
lastErrorMessage
```

Solo los rows `RETURNING` cuentan como `released`.

---

# 9. Crear Outbox en batch

Para cada row realmente liberado:

```ts
const outboxRows = releasedPosts.map((post) => ({
  id: randomUUID(),

  dedupeKey: outboxKeys.publish(post.id, post.revision),

  eventType: 'POST_PUBLISH',

  aggregateType: 'ScheduledPost',

  aggregateId: post.id,

  payload: {
    postId: post.id,
    revision: post.revision,
    scheduledFor: post.publishAt.toISOString(),
  },

  scheduledFor: post.publishAt,

  status: 'PENDING',
}));
```

Crear:

```ts
await tx.outboxEvent.createMany({
  data: outboxRows,
  skipDuplicates: true,
});
```

No ejecutar:

```text
findUnique
upsert
```

por cada post.

---

# 10. SemÃ¡ntica de dedupe

La dedupe key actual debe mantenerse:

```text
post-publish:<postId>:rev:<revision>
```

`skipDuplicates: true` debe garantizar que retries no creen eventos duplicados.

### Importante

Si existe un OutboxEvent con misma dedupeKey en estado:

```text
FAILED
```

el comportamiento actual de `ensureOutboxEvent()` lo rearma.

`createMany(skipDuplicates)` por sÃ­ solo **NO** rearma FAILED.

Por eso la implementaciÃ³n bulk debe cubrir ambos casos.

---

# 11. Bulk rearm de eventos FAILED

Antes o despuÃ©s del `createMany`, rearmar en bulk los FAILED existentes.

Como `scheduledFor` y `payload` son distintos por post, preferir SQL Postgres con una tabla `VALUES`.

Conceptualmente:

```sql
UPDATE "OutboxEvent" AS o
SET
  "status" = 'PENDING',
  "attempts" = 0,
  "lastError" = NULL,
  "processedAt" = NULL,
  "scheduledFor" = v."scheduledFor",
  "payload" = v."payload"::jsonb
FROM (
  VALUES
    (...),
    (...)
) AS v("dedupeKey","scheduledFor","payload")
WHERE
  o."dedupeKey" = v."dedupeKey"
  AND o."status" = 'FAILED';
```

Luego:

```ts
await tx.outboxEvent.createMany({
  data: outboxRows,
  skipDuplicates: true,
});
```

Resultado:

```text
FAILED existente
â†’ rearmado

PENDING/PUBLISHED existente
â†’ respetado

inexistente
â†’ creado
```

---

# 12. Helper nuevo recomendado

Crear en:

```text
packages/database/src/media-publication-gate.ts
```

una funciÃ³n:

```ts
export async function releasePostsForValidatedMediaBulk(
  tx: Prisma.TransactionClient,
  mediaAssetId: string,
  now = new Date(),
): Promise<{
  releasedCount: number;
  queuedCount: number;
  scheduledCount: number;
  outboxCreatedOrRearmedCount: number;
}>;
```

Si la funciÃ³n pÃºblica actual se usa en muchos sitios, mantener compatibilidad:

```ts
export async function
releasePostsForValidatedMedia(...) {
  const result =
    await releasePostsForValidatedMediaBulk(...);

  return result.releasedCount;
}
```

---

# 13. Timeout transaccional

DespuÃ©s de bulkificar, configurar explÃ­citamente la transacciÃ³n de finalizaciÃ³n:

```ts
await this.db.$transaction(
  async (tx) => {
    ...
  },
  {
    maxWait: 5000,
    timeout: 30000,
  },
);
```

### Importante

El `timeout: 30000` es defensa adicional.

**NO** debe utilizarse como sustituto del bulk.

La transacciÃ³n normal con 74 posts deberÃ­a quedar muy por debajo de 5s despuÃ©s de optimizar.

---

# 14. Separar processing de finalization

Introducir una separaciÃ³n conceptual clara en `MediaProcessor`:

```text
PHASE 1
process physical media

PHASE 2
finalize media in DB
```

Crear helper:

```ts
private async finalizeProcessedVideo(
  params: {
    id: string;
    rawKey: string;
    processedKey: string;
    thumbKey: string;
    leaseId: string;
    generation: number;
    stats: ...;
    meta: ...;
  },
): Promise<...>
```

La funciÃ³n debe hacer exclusivamente:

```text
MediaAsset CAS â†’ VALIDATED
releasePostsForValidatedMedia
```

No debe ejecutar:

```text
download
ffprobe
thumbnail
FFmpeg
R2 upload
```

---

# 15. Retry especÃ­fico de finalizaciÃ³n DB

Si el vÃ­deo ya fue subido correctamente y falla Prisma por un error transitorio:

```text
P2028
transaction closed
transaction not found
connection reset
timeout
temporary DB error
```

NO llamar inmediatamente a:

```text
handleProcessingFailure()
```

En vez de eso:

```text
retry finalizeProcessedVideo()
```

con backoff corto.

Por ejemplo:

```text
attempt 1
â†“ fail
150 ms
attempt 2
â†“ fail
350 ms
attempt 3
```

MÃ¡ximo:

```text
3 attempts
```

No mantener una transacciÃ³n entre retries.

Cada intento abre una nueva.

---

# 16. Clasificador de errores DB

Crear helper:

```ts
function isRetryableMediaFinalizationError(err: unknown): boolean;
```

Debe reconocer:

```text
Prisma P2028
transaction closed
transaction not found
timeout
connection reset
socket
ECONNRESET
ETIMEDOUT
```

No confundir con:

```text
invalid media
FFmpeg failure
R2 object missing
unsupported codec
```

---

# 17. NO marcar FAILED si output ya existe

Si:

```text
processed/video.mp4 uploaded âœ…
thumb.webp uploaded âœ…
```

y falla DB finalization:

```text
NO:
MediaAsset = FAILED

NO:
ScheduledPost = PUBLISH_FAILED

NO:
MEDIA_PROCESSING_FAILED
```

En ese caso mantener un estado recuperable.

---

# 18. Reestructurar `handleProcessingFailure`

AÃ±adir fase:

```ts
type MediaFailurePhase = 'DOWNLOAD' | 'PROBE' | 'THUMBNAIL' | 'ENCODE' | 'UPLOAD' | 'FINALIZE_DB';
```

Y cambiar firma:

```ts
handleProcessingFailure(id, leaseId, generation, err, job, phase);
```

Para:

```text
DOWNLOAD
PROBE
THUMBNAIL
ENCODE
UPLOAD
```

sÃ­ puede terminar en:

```text
MEDIA_PROCESSING_FAILED
```

si el error es terminal.

Para:

```text
FINALIZE_DB
```

no usar ese cÃ³digo.

Crear cÃ³digo interno:

```text
MEDIA_FINALIZATION_FAILED
```

o:

```text
MEDIA_FINALIZATION_RETRY_EXHAUSTED
```

pero no marcar automÃ¡ticamente las publicaciones como fallo de media si el archivo ya estÃ¡ listo.

---

# 19. Estrategia sin migraciÃ³n Prisma

Para esta primera correcciÃ³n no crear un nuevo enum/estado.

Si falla finalization despuÃ©s de retries, dejar el MediaAsset en un estado que maintenance ya pueda recuperar.

Preferencias:

```text
UPLOADED + QUEUED
```

o:

```text
PROCESSING con lease expirable
```

pero nunca:

```text
FAILED
```

por un fallo de DB posterior al upload.

La opciÃ³n elegida debe encajar con los recoveries existentes del Worker.

---

# 20. Evitar repetir FFmpeg

Si `processed/video.mp4` ya existe, un retry de finalization no debe volver a ejecutar:

```text
download
ffprobe
thumbnail
REMUX
FULL_TRANSCODE
upload
```

Mantener en memoria durante el mismo job los datos necesarios para reintentar solo la fase DB.

Opcionalmente, en recovery posterior, permitir un fast-path que detecte artifacts procesados existentes y trate de finalizar DB primero.

### PrecauciÃ³n

No reutilizar artifacts de una generation vieja sin validar lease/generation actual.

---

# 21. Error UX

El mensaje:

```text
No fue posible preparar el archivo multimedia para publicar.
```

solo debe mostrarse cuando realmente fallÃ³ preparaciÃ³n fÃ­sica.

Para finalization DB, si alguna vez llega a UI, usar algo como:

```text
El archivo fue preparado, pero la publicaciÃ³n estÃ¡ pendiente de recuperaciÃ³n automÃ¡tica.
```

Preferiblemente no mostrarlo como terminal si maintenance puede recuperarlo.

---

# 22. Corregir logging de BullMQ

Actualmente un terminal failure puede terminar con:

```text
media_processing_terminal_failure
```

y luego:

```text
Completed media processing job process-media
```

porque la funciÃ³n retorna sin throw.

Esto es engaÃ±oso.

Cambiar el contrato de `MediaProcessor.process()`:

```ts
type MediaProcessOutcome =
  | {
      status: 'VALIDATED';
      mediaAssetId: string;
    }
  | {
      status: 'STALE';
      mediaAssetId: string;
    }
  | {
      status: 'TERMINAL_FAILURE';
      mediaAssetId: string;
      phase: MediaFailurePhase;
    };
```

En bootstrap:

```ts
const result = await mediaProcessor.process(job);

if (result.status === 'VALIDATED') {
  log.info('Completed media processing job...');
}

if (result.status === 'TERMINAL_FAILURE') {
  log.error('Media processing ended in terminal failure...');
}
```

No registrar `Completed` para un fallo de negocio.

---

# 23. Observabilidad nueva

AÃ±adir logs:

```text
media_finalization_started
media_post_release_candidates
media_post_release_bulk_completed
media_outbox_bulk_completed
media_finalization_completed
media_finalization_retry
media_finalization_failed
```

Ejemplo:

```json
{
  "message": "media_post_release_bulk_completed",
  "mediaAssetId": "...",
  "candidateCount": 74,
  "releasedCount": 74,
  "queuedCount": 74,
  "scheduledCount": 0,
  "durationMs": 120
}
```

Medir tambiÃ©n:

```text
finalizationMs
releasePostsMs
releasedCount
outboxCount
```

---

# 24. Tests unitarios â€” bulk release

Actualizar:

```text
packages/database/src/media-publication-gate.test.ts
```

## Caso 1 â€” 2 posts

```text
1 due
1 future
```

Esperar:

```text
1 QUEUED
1 SCHEDULED
2 Outbox
```

## Caso 2 â€” 74 posts due

Crear fixture:

```text
74 WAITING_MEDIA
```

Esperar:

```text
releasedCount = 74
```

y verificar que NO se llama `updateMany` 74 veces.

El test debe comprobar un nÃºmero de operaciones O(1), no O(N).

## Caso 3 â€” 100 posts

Esperar:

```text
100 released
100 outbox rows
```

sin loops Prisma per-row.

## Caso 4 â€” revision stale

Snapshot:

```text
id=A
revision=2
```

DB actual:

```text
revision=3
```

Esperar:

```text
A no se libera
A no recibe nuevo Outbox
```

## Caso 5 â€” `facebookObjectId` existente

Esperar:

```text
no update
no Outbox
```

## Caso 6 â€” status concurrentemente cambiado a `CANCELLED`

Esperar:

```text
no release
```

---

# 25. Tests Outbox

Casos:

```text
Nuevo
â†’ create

PENDING existente
â†’ no duplicar

FAILED existente
â†’ rearm PENDING
â†’ attempts=0
â†’ lastError=null
â†’ processedAt=null

PUBLISHED existente
â†’ no rearm
â†’ no duplicar
```

---

# 26. Test de transacciÃ³n real

AÃ±adir test de integraciÃ³n con PostgreSQL real.

Fixture:

```text
1 MediaAsset PROCESSING
100 ScheduledPost WAITING_MEDIA
```

Ejecutar finalizaciÃ³n.

Esperar:

```text
MediaAsset VALIDATED
100 posts QUEUED
100 Outbox PENDING
```

Todo en una sola transacciÃ³n.

No mockear Prisma para este test.

---

# 27. Test 500 posts

Este test busca escalabilidad.

Crear:

```text
500 ScheduledPost
```

Esperar:

```text
500 released
500 outbox
```

y que no aparezca:

```text
P2028
transaction expired
```

No imponer tiempo exacto rÃ­gido de CI.

---

# 28. Test finalization retry

Simular:

```text
attempt 1:
P2028

attempt 2:
success
```

Esperar:

```text
NO FFmpeg second time
NO upload second time
MediaAsset VALIDATED
posts released
```

---

# 29. Test finalization exhaust

Simular 3 fallos DB.

Esperar:

```text
NO MEDIA_PROCESSING_FAILED
NO 74 posts PUBLISH_FAILED
```

El sistema debe dejar el MediaAsset en estado recuperable.

---

# 30. Maintenance recovery

Revisar `apps/worker/src/bootstrap.ts`.

El maintenance ya recupera:

```text
UPLOADED/QUEUED
PROCESSING lease expired
WAITING_MEDIA
```

Asegurar que el nuevo estado recuperable despuÃ©s de finalization DB failure entra en una de esas rutas.

No crear un estado huÃ©rfano como:

```text
PROCESSING
lease null
```

sin recuperaciÃ³n.

---

# 31. RecuperaciÃ³n del batch actual de 74 Pages

DespuÃ©s de desplegar el fix, recuperar el batch actual sin volver a crear 74 posts.

Primero identificar:

```text
MediaAsset id
publicationGroupId
```

Consultar:

```sql
SELECT
  id,
  status,
  "processingStatus",
  "processingGeneration",
  "rawStorageKey",
  "processedStorageKey",
  "thumbnailStorageKey",
  "processingError"
FROM "MediaAsset"
WHERE id = '<MEDIA_ID>';
```

DespuÃ©s:

```sql
SELECT
  status,
  "lastErrorCode",
  COUNT(*)
FROM "ScheduledPost"
WHERE "mediaAssetId" = '<MEDIA_ID>'
GROUP BY
  status,
  "lastErrorCode";
```

Esperado probable:

```text
74 PUBLISH_FAILED
MEDIA_PROCESSING_FAILED
```

Confirmar en R2:

```text
processed/video.mp4
processed/thumb.webp
```

Si existen, **NO** volver a subir ni reprocesar el vÃ­deo.

---

# 32. Script de reparaciÃ³n recomendado

Crear:

```text
scripts/recover-media-finalization.ts
```

ParÃ¡metros:

```text
--media-id
--dry-run
```

Debe:

1. buscar MediaAsset;
2. verificar processed key;
3. verificar thumbnail;
4. verificar objetos en R2;
5. no tocar si hay publicaciÃ³n ya `PUBLISHED` de forma incompatible;
6. restaurar MediaAsset a `VALIDATED`;
7. limpiar `processingError`;
8. mover Ãºnicamente posts con:
   ```text
   PUBLISH_FAILED
   lastErrorCode=MEDIA_PROCESSING_FAILED
   facebookObjectId=null
   ```
   hacia:
   ```text
   QUEUED o SCHEDULED
   ```
9. crear/rearmar Outbox en bulk;
10. hacerlo todo en transacciÃ³n;
11. imprimir resumen.

---

# 33. Dry-run obligatorio

Antes de reparaciÃ³n:

```bash
pnpm recover-media-finalization \
  --media-id <ID> \
  --dry-run
```

Salida esperada:

```text
MediaAsset found
processed object exists
thumbnail exists

Affected posts: 74

Would set:
MediaAsset VALIDATED

Would release:
74 posts

Would create/rearm:
74 outbox events
```

Solo entonces ejecutar real.

---

# 34. No usar Retry All antes del fix

Mientras el fix no estÃ© desplegado:

```text
NO usar Retry All
```

porque puede repetir el mismo camino defectuoso.

DespuÃ©s del fix, para este batch es preferible reparaciÃ³n controlada del MediaAsset original.

---

# 35. Evitar trabajo externo dentro de transaction

Dentro de:

```ts
$transaction(...)
```

NO ejecutar:

```text
R2
Redis
HTTP
FFmpeg
filesystem
sleep
```

Solo operaciones DB.

Esto debe quedar documentado.

---

# 36. Outbox notify

DespuÃ©s de commit exitoso:

```text
notify relay
```

No hacerlo dentro de la transacciÃ³n.

Si el Worker no tiene llamada directa al notifier, el relay ya hace polling periÃ³dico, por lo que no hace falta introducir una dependencia nueva.

---

# 37. Rollout

## Etapa 1

Merge:

```text
bulk release
bulk outbox
error classification
tests
logging
```

## Etapa 2

Deploy Worker Northflank.

No reactivar Worker Render.

## Etapa 3

Probar con:

```text
1 Page
5 Pages
20 Pages
74 Pages
```

## Etapa 4

Verificar logs:

```text
media_video_processing_completed
media_finalization_started
media_post_release_bulk_completed
media_outbox_bulk_completed
media_finalization_completed
```

No debe aparecer:

```text
P2028
Transaction already closed
Transaction not found
```

---

# 38. Acceptance test de 74 Pages

Crear un mismo MediaAsset para 74 ScheduledPost.

Resultado esperado:

```text
Media processing:
REMUX o FULL_TRANSCODE
â†“
VALIDATED
â†“
74 posts released
â†“
74 Outbox
â†“
BullMQ recibe publicaciones
```

Sin:

```text
MEDIA_PROCESSING_FAILED
```

---

# 39. Criterios de aceptaciÃ³n

```text
[ ] releasePostsForValidatedMedia ya no hace loops Prisma per-post

[ ] 74 posts se liberan mediante operaciones bulk

[ ] CAS por id+revision se conserva

[ ] facebookObjectId != null nunca se toca

[ ] CANCELLED nunca se libera

[ ] Outbox usa creaciÃ³n bulk

[ ] FAILED Outbox se rearma correctamente

[ ] PENDING/PUBLISHED no se duplica

[ ] transaction timeout configurado explÃ­citamente

[ ] finalization DB tiene retry independiente

[ ] retry DB no repite FFmpeg

[ ] retry DB no repite upload R2

[ ] P2028 no se clasifica como MEDIA_PROCESSING_FAILED

[ ] fallo DB no marca automÃ¡ticamente MediaAsset FAILED

[ ] fallo DB no marca todas las Pages PUBLISH_FAILED

[ ] logs distinguen processing vs finalization

[ ] BullMQ no registra "Completed" despuÃ©s de terminal business failure

[ ] test 74 posts pasa

[ ] test 100 posts pasa

[ ] test 500 posts pasa

[ ] test stale revision pasa

[ ] test existing facebookObjectId pasa

[ ] test outbox FAILED rearm pasa

[ ] integration test Postgres real pasa

[ ] Worker Docker build pasa

[ ] CI pasa
```

---

# 40. DefiniciÃ³n de terminado

El flujo final debe quedar:

```text
R2 raw/source.mp4
        â†“
Worker
        â†“
ffprobe
thumbnail
REMUX / audio transcode / full transcode
        â†“
R2 processed/video.mp4
        â†“
â”Œâ”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”
â”‚ DB FINALIZATION             â”‚
â”‚                             â”‚
â”‚ MediaAsset â†’ VALIDATED      â”‚
â”‚ bulk release posts          â”‚
â”‚ bulk Outbox                 â”‚
â””â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”˜
        â†“
commit
        â†“
Outbox Relay
        â†“
BullMQ
        â†“
Facebook
```

Si DB finalization falla:

```text
processed/video.mp4 ya existe
        â†“
retry DB finalization
        â†“
NO repetir FFmpeg
NO marcar media FAILED
NO marcar 74 Pages fallidas
```

---

# 41. Instrucciones concretas para Codex

Antes de cambiar cÃ³digo:

1. Leer:

   ```text
   packages/database/src/media-publication-gate.ts
   packages/database/src/media-publication-gate.test.ts
   apps/worker/src/media-processor.ts
   apps/worker/src/bootstrap.ts
   apps/api/src/posts/posts.service.ts
   ```

2. Localizar todos los usos de:

   ```text
   releasePostsForValidatedMedia
   ensureOutboxEvent
   MEDIA_PROCESSING_FAILED
   ```

3. No cambiar Prisma schema.

4. No crear migraciones.

5. No cambiar queue names.

6. No cambiar dedupeKey contract.

7. No tocar Meta publisher.

8. Mantener lease/generation CAS.

9. Implementar primero:

   ```text
   bulk DB release
   ```

10. DespuÃ©s:

    ```text
    DB finalization retry
    ```

11. DespuÃ©s:

    ```text
    observability
    ```

12. Finalmente:
    ```text
    recovery script
    tests
    ```

---

# 42. Reporte final esperado de Codex

Al terminar, responder con:

```text
1. Root cause confirmado
2. Archivos modificados
3. NÃºmero de queries antes vs despuÃ©s
4. Nueva estrategia de bulk release
5. CÃ³mo se preserva CAS
6. CÃ³mo se rearma Outbox FAILED
7. CÃ³mo funciona finalization retry
8. CÃ³mo evita repetir FFmpeg
9. Tests aÃ±adidos
10. Resultado de lint/typecheck/test/build
11. CÃ³mo recuperar el batch de 74 Pages
12. Riesgos residuales
```

---

# 43. Prioridad

Orden estricto:

```text
P0.1 bulk release
P0.2 bulk Outbox
P0.3 corregir clasificaciÃ³n de errores
P0.4 retry de finalization DB
P0.5 recovery del batch actual
P1   mejorar logging/result contract
P1   integration tests de escala
```

La correcciÃ³n principal no debe consistir simplemente en aumentar:

```text
transaction timeout 5s â†’ 30s
```

Eso solo oculta el problema.

La soluciÃ³n real es:

```text
hacer O(1) round-trips de DB por batch
```

en vez de:

```text
O(N) queries por Page
```

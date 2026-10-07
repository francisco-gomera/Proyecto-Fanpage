# PLAN V2 — Hardening, asincronía y optimización del módulo de Analíticas

**Repositorio:** `francisco-gomera/Proyecto-Fanpage`  
**Base revisada:** `main` @ `552d70b9c4f216466f1eb980f76da23c4ac30b7c`  
**Objetivo:** corregir y endurecer el sistema de Analíticas sin romper el publicador, el Worker, BullMQ, Outbox, media processing ni el nuevo ordenamiento de columnas.

## 0. Estado actual confirmado

El último cambio del usuario añade ordenamiento por Page, Seguidores, Posts, Me gusta, Comentarios y Views en `apps/web/app/analytics/page.tsx`.

Ese cambio debe preservarse. No rehacer ni eliminar `sortField`, `sortDirection`, `toggleSort()` ni `sortedPages`.

## 1. Problemas confirmados

- **P0 — Sync manual bloqueante:** `POST /analytics/sync` sigue haciendo `await collector.syncAll()` y mantiene la request HTTP abierta hasta terminar todas las Pages.
- **P0 — Falta aislamiento por workspace:** `syncAll()` consulta todas las Pages `SELECTED/ACTIVE` sin `workspaceId`.
- **P0/P1 — Meta sin timeout explícito:** `fetch()` puede esperar demasiado y bloquear un batch.
- **P1 — Collector pesado dentro de Render API:** el backfill no debería vivir dentro del proceso HTTP.
- **P1 — Persistencia fila por fila:** posts y daily views hacen `await upsert()` dentro de loops.
- **P1 — 90 días en cada sync:** no diferencia primer backfill de sync incremental.
- **P1 — Views puede fallar y la Page seguir contando como success.**
- **P1 — `canAnalyze` solo refleja Page tasks, no el scope `read_insights`.**
- **P1 — Analytics actualiza `FacebookPage.lastSyncedAt`, mezclando dos conceptos.**
- **P1 — Freshness global usa la Page más reciente y puede ocultar Pages stale.**
- **P2 — Dashboard agrega muchas filas en Node en vez de delegar COUNT/SUM/GROUP BY a PostgreSQL.**

## 2. Arquitectura objetivo

```text
Browser
   │ POST /analytics/sync
   ▼
Render API
   │ crea AnalyticsSyncRun
   ▼
PostgreSQL
   │ status=PENDING
   ├──────── GET status/progress ─────── Browser
   ▼
Northflank Worker
   │ claim PENDING
   ▼
RUNNING
   ├── Meta followers
   ├── Meta published_posts
   ├── Meta page_media_view
   ├── bulk DB writes
   ▼
SUCCEEDED / PARTIAL / FAILED
```

No usar Redis como fuente de estado y no crear una cola BullMQ nueva para Analytics. PostgreSQL será la cola durable de Analytics.

## 3. P0.1 — Crear `AnalyticsSyncRun`

Añadir enums Prisma:

```prisma
enum AnalyticsSyncStatus {
  PENDING
  RUNNING
  SUCCEEDED
  PARTIAL
  FAILED
}

enum AnalyticsSyncTrigger {
  MANUAL
  SCHEDULED
  INITIAL_BACKFILL
}
```

Crear modelo:

```prisma
model AnalyticsSyncRun {
  id                 String              @id @default(cuid())
  workspaceId        String
  requestedByUserId  String?
  requestedPageId    String?

  trigger            AnalyticsSyncTrigger
  status             AnalyticsSyncStatus @default(PENDING)

  requestedAt        DateTime            @default(now())
  startedAt          DateTime?
  completedAt        DateTime?
  heartbeatAt        DateTime?

  attemptCount       Int                 @default(0)

  pagesTotal         Int                 @default(0)
  pagesProcessed     Int                 @default(0)
  pagesSucceeded     Int                 @default(0)
  pagesPartial       Int                 @default(0)
  pagesFailed        Int                 @default(0)

  followersSucceeded Int                 @default(0)
  postsSucceeded     Int                 @default(0)
  viewsSucceeded     Int                 @default(0)

  errorSummary       Json?

  createdAt          DateTime            @default(now())
  updatedAt          DateTime            @updatedAt

  workspace Workspace
    @relation(fields: [workspaceId], references: [id], onDelete: Cascade)

  @@index([workspaceId, requestedAt])
  @@index([status, requestedAt])
}
```

Crear partial unique index en la migración SQL:

```sql
CREATE UNIQUE INDEX "AnalyticsSyncRun_workspace_active_key"
ON "AnalyticsSyncRun" ("workspaceId")
WHERE "status" IN ('PENDING', 'RUNNING');
```

Un workspace solo puede tener un run activo.

## 4. P0.2 — Convertir `POST /analytics/sync` en `202 Accepted`

Eliminar del controller:

```ts
const report = await this.collector.syncAll();
```

Nuevo flujo:

```ts
@Post('sync')
@HttpCode(HttpStatus.ACCEPTED)
triggerSync(@Req() req: AuthRequest, @Body() body: unknown) {
  return this.analyticsSync.requestSync({
    userId: req.auth.userId,
    workspaceId: req.auth.workspaceId,
    input: body,
  });
}
```

Respuesta:

```json
{
  "accepted": true,
  "runId": "...",
  "status": "PENDING"
}
```

Objetivo: responder en menos de 500 ms y no hacer Graph calls dentro de esa request.

## 5. Scope opcional por Page

Crear Zod:

```ts
analyticsSyncRequestSchema = z.object({
  pageId: z.string().min(1).optional(),
});
```

Si llega `pageId`, comprobar que pertenece al workspace autenticado. Usar siempre `FacebookPage.id`, no el provider Facebook ID enviado por cliente.

## 6. P0.3 — Endpoints de estado

Crear:

```http
GET /analytics/sync/latest
GET /analytics/sync/:runId
```

Filtrar siempre por `req.auth.workspaceId`.

DTO:

```ts
type AnalyticsSyncStatusDto = {
  id: string;
  status: 'PENDING' | 'RUNNING' | 'SUCCEEDED' | 'PARTIAL' | 'FAILED';
  progress: {
    total: number;
    processed: number;
    succeeded: number;
    partial: number;
    failed: number;
    percent: number;
  };
  requestedAt: string;
  startedAt: string | null;
  completedAt: string | null;
  heartbeatAt: string | null;
};
```

Errores, si se exponen, deben estar sanitizados.

## 7. P0.4 — Mover ejecución al Worker Northflank

La API debe conservar:

```text
analytics.controller.ts
analytics.service.ts
analytics-sync.service.ts
```

La ejecución pesada debe moverse a:

```text
apps/worker/src/analytics/
  analytics-runner.ts
  analytics-collector.ts
  analytics-types.ts
```

No importar código de `apps/api` desde Worker.

## 8. P0.5 — Cliente Meta compartido

Extraer la lectura de Meta a un package compartido, preferiblemente:

```text
packages/meta/
  package.json
  tsconfig.json
  src/index.ts
  src/meta-http-client.ts
  src/analytics-client.ts
```

Mover/reutilizar:

```text
getPageAnalyticsProfile()
listPublishedPostMetrics()
getDailyPageViews()
```

No mover OAuth ni el publisher en el mismo PR si no hace falta.

Objetivo: API y Worker usan la misma implementación de `appsecret_proof`, timeout, retry y normalización.

## 9. P0.6 — Timeout y retry Meta

Añadir:

```env
META_READ_TIMEOUT_MS=20000
ANALYTICS_PAGE_TIMEOUT_MS=120000
```

Usar:

```ts
signal: AbortSignal.timeout(timeoutMs);
```

Retry máximo total: 3 intentos.

Reintentar timeout, network, 429, 5xx y errores transient. No reintentar AUTH, PERMISSION ni VALIDATION.

Una Page que excede el timeout completo no debe bloquear el resto del run.

## 10. P0.7 — Runner Postgres-driven

Variables:

```env
ANALYTICS_RUNNER_ENABLED=true
ANALYTICS_RUNNER_POLL_MS=5000
ANALYTICS_RUN_HEARTBEAT_MS=60000
ANALYTICS_RUN_STALE_MS=900000
```

Usar loop recursivo con `setTimeout`, no `setInterval`.

Claim con CAS:

```ts
const updated = await prisma.analyticsSyncRun.updateMany({
  where: { id: candidate.id, status: 'PENDING' },
  data: {
    status: 'RUNNING',
    startedAt: new Date(),
    heartbeatAt: new Date(),
    attemptCount: { increment: 1 },
  },
});

if (updated.count !== 1) return;
```

## 11. P0.8 — Workspace isolation obligatorio

Las Pages de un run deben cargarse con:

```ts
where: {
  workspaceId: run.workspaceId,
  selectionStatus: 'SELECTED',
  accessStatus: 'ACTIVE',
  ...(run.requestedPageId ? { id: run.requestedPageId } : {}),
}
```

Los scheduled syncs deben ser por workspace, nunca un run global para toda la plataforma.

## 12. Heartbeat y stale recovery

Actualizar `heartbeatAt` cada 30–60 s.

Si un run `RUNNING` tiene heartbeat stale:

```text
attemptCount < 2 → volver a PENDING
attemptCount >= 2 → FAILED / ANALYTICS_RUN_STALE
```

## 13. P1.1 — Validar permisos reales

Crear helper:

```ts
canUseFacebookAnalytics({
  grantedTasks,
  grantedScopes,
});
```

Solo disponible si existe:

```text
task: ANALYZE | MANAGE | ADMINISTER
Y
scope: read_insights
```

Añadir a DTO:

```ts
analyticsAvailability:
  | 'AVAILABLE'
  | 'MISSING_READ_INSIGHTS'
  | 'MISSING_ANALYZE_TASK'
  | 'ACCESS_LOST'
  | 'TOKEN_ERROR'
  | 'NO_DATA';
```

La UI debe mostrar reautorización solo cuando corresponda a `MISSING_READ_INSIGHTS`.

## 14. P1.2 — Resultado por etapas

Definir:

```ts
type PageAnalyticsSyncResult = {
  pageId: string;
  followers: 'SUCCEEDED' | 'FAILED' | 'SKIPPED';
  posts: 'SUCCEEDED' | 'FAILED' | 'SKIPPED';
  views: 'SUCCEEDED' | 'FAILED' | 'SKIPPED';
  outcome: 'SUCCEEDED' | 'PARTIAL' | 'FAILED';
};
```

Semántica:

```text
SUCCEEDED = followers + posts + views OK
PARTIAL   = al menos una etapa OK y otra FAIL
FAILED    = ninguna etapa principal pudo actualizarse
```

El run final será `PARTIAL` si algunas Pages o stages fallan pero existe información actualizada.

## 15. P1.3 — Timestamps específicos de Analytics

Añadir a `FacebookPage`:

```prisma
analyticsLastSyncedAt DateTime?
analyticsBackfilledAt DateTime?
```

Analytics debe dejar de modificar `lastSyncedAt`.

## 16. P1.4 — Backfill e incremental

Primera sincronización:

```text
analyticsBackfilledAt == null
→ followers actual
→ posts 90 días
→ views 90 días
```

Sync normal:

```env
ANALYTICS_INCREMENTAL_DAYS=7
```

Después del backfill:

```text
followers actual
posts 7 días
views 7 días
```

Opcional: deep refresh de posts de 90 días una vez al día para refrescar likes/comments antiguos.

## 17. P1.5 — Bulk upsert de daily views

Crear:

```text
packages/database/src/analytics.ts
```

Usar PostgreSQL `INSERT ... ON CONFLICT DO UPDATE`.

Importante: actualizar views no debe borrar followers, y actualizar followers no debe borrar views.

Ejemplo conceptual:

```sql
"viewsCount" = COALESCE(EXCLUDED."viewsCount", current."viewsCount"),
"followersCount" = COALESCE(EXCLUDED."followersCount", current."followersCount"),
"collectedAt" = EXCLUDED."collectedAt",
"updatedAt" = NOW()
```

## 18. P1.6 — Bulk upsert de posts

Crear helper bulk para:

```text
FacebookPageContentMetric
```

Actualizando:

```text
providerCreatedAt
likeCount
commentCount
lastSeenAt
lastSyncedAt
updatedAt
```

Usar chunking:

```env
ANALYTICS_DB_BATCH_SIZE=500
```

No hacer Graph requests dentro de transacciones DB.

## 19. P1.7 — Concurrencia configurable

Añadir:

```env
ANALYTICS_SYNC_CONCURRENCY=2
```

Mantener 2 inicialmente y subir solo después de medir Meta rate limits y DB.

## 20. P1.8 — Auto-sync desde Worker

Variables:

```env
ANALYTICS_AUTO_SYNC_ENABLED=true
ANALYTICS_AUTO_SYNC_INTERVAL_MS=21600000
ANALYTICS_SCHEDULER_CHECK_MS=300000
```

El scheduler solo crea `AnalyticsSyncRun(PENDING)`. El runner procesa.

No usar BullMQ para Analytics.

## 21. P1.9 — UI asíncrona

Preservar el ordenamiento actual.

Cambiar `handleManualSync()`:

```text
POST /analytics/sync
→ recibir runId
→ polling GET /analytics/sync/:runId
```

Añadir:

```ts
const [syncRun, setSyncRun] = useState<AnalyticsSyncStatusDto | null>(null);
```

Poll cada 2.5–3 s mientras esté `PENDING/RUNNING`.

Al montar la página:

```text
GET /analytics/sync/latest
```

Si existe run activo, reanudar polling.

## 22. UI de progreso

Mostrar:

```text
Sincronizando analíticas
32 / 74 Pages
43%

Correctas: 29
Parciales: 2
Fallidas: 1
```

Durante run activo:

```text
botón disabled
texto "Sincronización en curso"
```

Al finalizar:

```text
SUCCEEDED → verde
PARTIAL   → ámbar
FAILED    → rojo
```

y recargar `GET /analytics`.

## 23. Preservar sorting actual

No reemplazar `apps/web/app/analytics/page.tsx` con una versión antigua.

Conservar:

```text
useMemo
SortField
SortDirection
toggleSort
sortedPages
ArrowUpDown
ArrowUp
ArrowDown
```

Opcional posterior: followers `null` siempre al final y `aria-sort`.

## 24. P1.10 — Freshness correcto

No usar solo el máximo `collectedAt`.

DTO:

```ts
freshness: {
  lastCollectedAt: string | null;
  stale: boolean;
  freshPages: number;
  stalePages: number;
}
```

Global stale debe reflejar Pages analytics-capable que estén realmente stale.

## 25. No-data vs zero

Cambiar idealmente:

```ts
type AnalyticsDailyViewDto = {
  date: string;
  views: number | null;
};
```

Semántica:

```text
null = no sincronizado/no data
0 = Meta confirmó cero
```

También considerar:

```ts
totals.followersCurrent: number | null
```

para no mostrar 0 cuando aún no existe snapshot.

## 26. BigInt safety

Antes de convertir:

```ts
Number(record.viewsCount);
```

validar contra `Number.MAX_SAFE_INTEGER`.

## 27. P2 — Optimizar consultas del dashboard

Después de estabilizar el runner:

- latest followers con `DISTINCT ON` o equivalente;
- latest collectedAt una fila por Page;
- `COUNT(posts)`;
- `SUM(likes)`;
- `SUM(comments)`;
- `SUM(views) GROUP BY page/date`.

Evitar cargar todo el historial en Node solo para agregar.

## 28. Config y `.env.example`

Actualizar `packages/config/src/index.ts` y `.env.example` con:

```env
ANALYTICS_RUNNER_ENABLED=true
ANALYTICS_RUNNER_POLL_MS=5000
ANALYTICS_RUN_HEARTBEAT_MS=60000
ANALYTICS_RUN_STALE_MS=900000

ANALYTICS_AUTO_SYNC_ENABLED=true
ANALYTICS_AUTO_SYNC_INTERVAL_MS=21600000
ANALYTICS_SCHEDULER_CHECK_MS=300000

ANALYTICS_SYNC_CONCURRENCY=2
ANALYTICS_INCREMENTAL_DAYS=7
ANALYTICS_DB_BATCH_SIZE=500
ANALYTICS_PAGE_TIMEOUT_MS=120000

META_READ_TIMEOUT_MS=20000
META_INSIGHTS_VIEWS_METRIC=page_media_view
```

## 29. Render vs Northflank

### Render API

No habilitar runner. Debe servir API y crear/leer runs.

### Northflank Worker

Debe tener:

```text
DATABASE_URL
META_APP_SECRET
META_GRAPH_API_VERSION
TOKEN_ENCRYPTION_KEY_V*
TOKEN_ENCRYPTION_ACTIVE_VERSION

ANALYTICS_RUNNER_ENABLED=true
ANALYTICS_AUTO_SYNC_ENABLED=true
...
```

El Worker ya depende de `@fanpage/security`; usar `TokenVault` directamente, no importar `TokenVaultService` del API.

## 30. Key rotation

El Worker debe disponer de todas las claves aún necesarias:

```text
TOKEN_ENCRYPTION_KEY_V1
TOKEN_ENCRYPTION_KEY_V2
...
```

porque cada Page indica `encryptionKeyVersion`.

## 31. Logs obligatorios

```text
analytics_run_requested
analytics_run_claimed
analytics_page_sync_started
analytics_page_sync_completed
analytics_page_sync_partial
analytics_page_sync_failed
analytics_run_completed
analytics_run_recovered_stale
```

Nunca loguear tokens ni `appsecret_proof`.

## 32. Tests P0

```text
POST sync → 202
no Graph call en request
workspace isolation
pageId ajeno → 404
duplicate active run → 409
GET status cross-workspace → 404
```

## 33. Tests runner

```text
PENDING → RUNNING
CAS evita doble claim
heartbeat
stale recovery
attempt limit
```

## 34. Tests timeout/partial

```text
fetch no responde → abort/retry acotado
una Page lenta no bloquea resto

followers OK
posts OK
views PERMISSION
→ Page PARTIAL
→ run PARTIAL
```

## 35. Tests permisos

```text
ANALYZE + read_insights → AVAILABLE
ANALYZE + no read_insights → MISSING_READ_INSIGHTS
read_insights + no task → MISSING_ANALYZE_TASK
```

## 36. Tests bulk

```text
90 daily rows → bulk upsert
followers existentes no se borran

500 post rows → chunk/bulk
no duplicates
likes/comments se actualizan
```

## 37. Tests incremental

```text
analyticsBackfilledAt NULL → 90 días
analyticsBackfilledAt set → 7 días
```

## 38. Tests UI

```text
sorting actual sigue funcionando
POST devuelve runId
progress polling
reload recupera run
SUCCESS/PARTIAL/FAILED
sortField no se pierde tras refresh
```

## 39. Scale test

Fixture de 74 Pages.

Validar:

```text
concurrency=2
progress llega a 74
no cross-workspace
HTTP sync no espera minutos
```

## 40. CI y migraciones

Crear migración nueva. No modificar:

```text
20260930162336_add_facebook_analytics
```

CI debe seguir pasando:

```text
format
lint
typecheck
migrate:deploy
tests
build
Docker API
Docker Worker
Docker Web
```

Añadir tests reales PostgreSQL para:

```text
partial unique active run
CAS claim
bulk SQL
```

## 41. Data deletion

`AnalyticsSyncRun.workspaceId` debe usar `onDelete: Cascade`.

Las tablas analytics actuales ya cuelgan de `FacebookPage` con cascade.

## 42. Rollout

### Release 1

```text
AnalyticsSyncRun
workspace isolation
202 API
status endpoints
Meta timeout
```

### Release 2

```text
Worker runner
ANALYTICS_RUNNER_ENABLED=true
ANALYTICS_AUTO_SYNC_ENABLED=false
```

Probar 1, 5, 20 y 74 Pages.

### Release 3

```text
bulk writes
incremental sync
PARTIAL semantics
analytics timestamps
```

### Release 4

```text
UI progress
reload resume
freshness/no-data
```

### Release 5

```text
ANALYTICS_AUTO_SYNC_ENABLED=true
```

## 43. Eliminar collector viejo

Cuando el Worker esté validado, eliminar:

```text
apps/api/src/analytics/analytics.collector.ts
AnalyticsCollector provider
ENABLE_ANALYTICS_COLLECTOR
ANALYTICS_SYNC_INTERVAL_MS viejo
```

No dejar API collector y Worker runner activos a la vez.

## 44. No tocar publicación

Este trabajo no debe cambiar:

```text
facebook-publishing
media-processing
Outbox POST_PUBLISH
Outbox MEDIA_PROCESS
video optimization
media finalization
reconciliation
```

Analytics tampoco debe añadirse al `maintenance` BullMQ existente.

## 45. Criterios de aceptación P0

```text
[ ] POST /analytics/sync responde 202 rápido
[ ] no hace Graph calls en la request
[ ] sync manual aislado por workspace
[ ] status aislado por workspace
[ ] un solo run activo por workspace
[ ] Meta GET tiene timeout
[ ] Page lenta no bloquea indefinidamente
[ ] runner vive en Northflank Worker
[ ] Render API no ejecuta backfill
```

## 46. Criterios de aceptación P1

```text
[ ] progreso durable
[ ] SUCCEEDED/PARTIAL/FAILED
[ ] read_insights + task validados juntos
[ ] analyticsLastSyncedAt
[ ] analyticsBackfilledAt
[ ] views bulk
[ ] posts bulk
[ ] first sync 90d
[ ] normal sync 7d
[ ] UI progress
[ ] reload resume
[ ] freshness correcto
[ ] no-data != 0
[ ] sorting actual intacto
```

## 47. Archivos a revisar antes de implementar

```text
apps/web/app/analytics/page.tsx
apps/web/components/analytics/views-line-chart.tsx
apps/web/lib/api.ts

apps/api/src/analytics/analytics.controller.ts
apps/api/src/analytics/analytics.collector.ts
apps/api/src/analytics/analytics.service.ts
apps/api/src/analytics/analytics.module.ts
apps/api/src/meta/meta-graph.client.ts
apps/api/src/facebook-pages/facebook-pages.service.ts
apps/api/src/auth/auth.service.ts

apps/worker/src/bootstrap.ts
apps/worker/package.json
apps/worker/Dockerfile

packages/contracts/src/index.ts
packages/config/src/index.ts
packages/security/src/index.ts
packages/database/src/index.ts
packages/database/prisma/schema.prisma

.env.example
.github/workflows/ci.yml
.github/workflows/deploy.yml
```

## 48. Reporte final requerido al agente

```text
1. Base commit
2. Root causes corregidos
3. Archivos modificados
4. Migración
5. POST 202
6. Workspace isolation
7. Worker runner
8. Claim/heartbeat/stale recovery
9. Timeout/retry Meta
10. Permission model
11. SUCCEEDED/PARTIAL/FAILED
12. Bulk writes
13. Incremental sync
14. UI progress
15. Sorting preservado
16. Tests
17. format/lint/typecheck/test/build
18. Variables nuevas de Render
19. Variables nuevas de Northflank
20. Riesgos residuales
```

## 49. Resultado final

Antes:

```text
Click sync
→ browser espera minutos
→ Render procesa 74 Pages
→ 90 días siempre
→ miles de upserts
→ no progreso durable
```

Después:

```text
Click sync
→ 202 Accepted
→ runId
→ Worker Northflank
→ workspace aislado
→ progreso durable
→ Meta timeout/retry
→ bulk writes
→ 90d solo backfill
→ 7d incremental
→ SUCCEEDED/PARTIAL/FAILED
→ UI actualiza
→ sorting de columnas intacto
```

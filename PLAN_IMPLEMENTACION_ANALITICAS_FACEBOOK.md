# Plan de implementación — Módulo de Analíticas de Facebook

**Proyecto:** `francisco-gomera/Proyecto-Fanpage`  
**Objetivo:** añadir un menú `/analytics` para mostrar:

- Seguidores actuales
- Número de publicaciones
- Número de Me gusta
- Número de comentarios
- Views por día

**Períodos:** 7, 28 y 90 días.  
**Filtros:** todas las Pages seleccionadas o una Page concreta.

---

## 1. Alcance del MVP

No replicar Meta Business Suite completa.

Implementar únicamente:

```text
Seguidores actuales
Publicaciones del período
Me gusta recibidos por publicaciones del período
Comentarios recibidos por publicaciones del período
Views por día
```

No incluir todavía:

```text
Reels específicos
watch time
shares
reach
impressions
demografía
ads
stories
performance score
```

---

## 2. Base existente aprovechable

El repositorio ya dispone de:

```text
Facebook Login / Meta OAuth
Page Access Tokens cifrados
facebookPageId
workspace isolation
Page tasks
MetaGraphClient
PostgreSQL / Prisma
Nest API
Next.js
Worker always-on
```

`FacebookPage` ya guarda:

```text
facebookPageId
name
pictureUrl
grantedTasks
pageTokenCiphertext
pageTokenIv
pageTokenAuthTag
encryptionKeyVersion
accessStatus
selectionStatus
```

El navegador nunca debe recibir Page Access Tokens.

Arquitectura:

```text
Browser
↓
Nest API / Worker
↓
Meta Graph API
```

---

## 3. Permiso Meta nuevo

Actualmente se usan:

```text
pages_show_list
pages_read_engagement
pages_manage_posts
pages_manage_engagement
```

Añadir:

```text
read_insights
```

Actualizar `requiredScopes` en:

```text
apps/api/src/auth/auth.service.ts
apps/api/src/facebook-pages/facebook-pages.service.ts
```

Como el proyecto usa `META_LOGIN_CONFIGURATION_ID`, actualizar también la Facebook Login for Business Configuration en Meta Developer Dashboard.

Usuarios existentes deberán usar el flujo `REAUTHORIZE`.

---

## 4. Verificar capacidad ANALYZE

`me/accounts` ya devuelve `tasks` y el repo las guarda en `FacebookPage.grantedTasks`.

Añadir en contracts:

```ts
export function canAnalyzePage(tasks: string[]) {
  return tasks.includes('ANALYZE');
}
```

Si falta, no bloquear publicación. Solo analytics debe marcar la Page como no disponible para Insights.

---

## 5. FASE 0 obligatoria — validar Graph API actual

Meta cambia métricas de Insights con frecuencia.

Antes de fijar schema/cliente definitivo, validar contra `META_GRAPH_API_VERSION` actual:

```text
followers_count
/{page-id}/published_posts
reactions.type(LIKE).summary(total_count)
comments.summary(true)
Page Insights daily views
```

Para Views probar primero:

```text
page_media_view
period=day
```

Si la versión actual lo rechaza o lo marca deprecated, NO inventar una métrica alternativa.

Encapsular el nombre confirmado en una única constante interna del cliente.

---

## 6. Definición exacta de métricas

### Seguidores actuales

Fuente:

```text
GET /{page-id}?fields=followers_count
```

El valor no cambia al seleccionar 7/28/90 días.

### Número de publicaciones

Contar publicaciones de la Page dentro del rango seleccionado usando:

```text
/{page-id}/published_posts
```

No limitarlo a posts creados por Creando-Fanpage.

### Número de Me gusta

Suma del total actual de reacciones `LIKE` de las publicaciones publicadas dentro del período.

Usar, si la versión actual lo soporta:

```text
reactions.type(LIKE).limit(0).summary(total_count)
```

### Número de comentarios

Suma del total actual de comentarios de las publicaciones publicadas dentro del período.

Usar:

```text
comments.limit(0).summary(true)
```

### Views por día

Fuente:

```text
/{page-id}/insights
```

con la métrica diaria confirmada en FASE 0.

Para todas las Pages:

```text
views(day) = SUM(views de cada Page ese día)
```

---

## 7. No consultar Meta en cada render

NO hacer:

```text
GET /analytics
→ 74 Pages
→ 74×N Graph calls
```

Arquitectura:

```text
Meta Graph API
      ↓
Analytics Collector
      ↓
PostgreSQL
      ↓
Nest Analytics API
      ↓
Next.js /analytics
```

---

## 8. Nuevos modelos Prisma

### FacebookPageAnalyticsDaily

```prisma
model FacebookPageAnalyticsDaily {
  id              String   @id @default(cuid())
  facebookPageId  String
  metricDate      DateTime
  followersCount  Int?
  viewsCount      BigInt?
  collectedAt     DateTime @default(now())
  createdAt       DateTime @default(now())
  updatedAt       DateTime @updatedAt

  facebookPage FacebookPage
    @relation(fields: [facebookPageId], references: [id], onDelete: Cascade)

  @@unique([facebookPageId, metricDate])
  @@index([metricDate])
  @@index([facebookPageId, metricDate])
}
```

`metricDate` normalizado a UTC 00:00.

### FacebookPageContentMetric

```prisma
model FacebookPageContentMetric {
  id                String   @id @default(cuid())
  facebookPageId    String
  providerPostId    String
  providerCreatedAt DateTime
  likeCount         Int      @default(0)
  commentCount      Int      @default(0)
  lastSeenAt        DateTime
  lastSyncedAt      DateTime
  createdAt         DateTime @default(now())
  updatedAt         DateTime @updatedAt

  facebookPage FacebookPage
    @relation(fields: [facebookPageId], references: [id], onDelete: Cascade)

  @@unique([facebookPageId, providerPostId])
  @@index([facebookPageId, providerCreatedAt])
}
```

Añadir relaciones a `FacebookPage`.

---

## 9. Semántica de likes/comments

Likes y comentarios pueden seguir aumentando días después de publicar.

Para el MVP, guardar el valor actual por post:

```text
likeCount
commentCount
```

y para un rango:

```text
SUM valores actuales de posts publicados dentro de ese rango
```

No intentar todavía medir likes/comentarios recibidos exactamente cada día.

---

## 10. Migración Prisma

Crear migración nueva:

```text
add_facebook_analytics
```

No modificar migraciones históricas.

Validar:

```bash
pnpm db:generate
pnpm db:migrate
```

Deploy:

```bash
pnpm db:migrate:deploy
```

---

## 11. Extender MetaGraphClient

Modificar:

```text
apps/api/src/meta/meta-graph.client.ts
```

No dispersar `fetch()` por services.

Añadir:

```ts
getPageAnalyticsProfile(pageId, pageToken);
```

Retorno:

```ts
{
  id: string;
  followersCount: number | null;
}
```

Añadir:

```ts
listPublishedPostMetrics({
  pageId,
  pageToken,
  since,
  until,
});
```

Retorno:

```ts
Array<{
  providerPostId: string;
  createdAt: Date;
  likeCount: number;
  commentCount: number;
}>;
```

Debe soportar paging completo y protección de cursor repetido.

Añadir:

```ts
getDailyPageViews({
  pageId,
  pageToken,
  since,
  until,
});
```

Retorno:

```ts
Array<{
  date: Date;
  views: bigint;
}>;
```

El resto del sistema no debe conocer la respuesta cruda de Graph Insights.

---

## 12. Errores Meta

Reutilizar:

```text
AUTH
PERMISSION
RATE_LIMIT
TRANSIENT
VALIDATION
```

GETs con retries acotados y backoff.

Cuando falte `read_insights`, devolver un error de dominio como:

```text
ANALYTICS_PERMISSION_REQUIRED
```

para activar UX de reautorización.

---

## 13. Nuevo AnalyticsModule

Crear:

```text
apps/api/src/analytics/
```

Archivos:

```text
analytics.module.ts
analytics.controller.ts
analytics.service.ts
analytics.collector.ts
analytics.service.test.ts
analytics.collector.test.ts
```

Registrar en `AppModule`.

---

## 14. Endpoint principal

```http
GET /analytics?days=28
```

Opcional:

```http
GET /analytics?days=28&pageId=<internal-id>
```

`pageId` es el ID Prisma interno, no el provider ID.

---

## 15. Query schema

En `@fanpage/contracts`:

```ts
analyticsQuerySchema;
```

Con:

```ts
days: 7 | 28 | 90
pageId?: string
```

Default:

```text
28
```

---

## 16. Workspace isolation

Antes de responder:

```text
FacebookPage.workspaceId == req.auth.workspaceId
```

Si no pertenece:

```text
404 PAGE_NOT_OWNED
```

---

## 17. DTO del dashboard

```ts
type AnalyticsDashboardDto = {
  range: {
    days: 7 | 28 | 90;
    from: string;
    to: string;
  };

  generatedAt: string;

  freshness: {
    lastCollectedAt: string | null;
    stale: boolean;
  };

  totals: {
    followersCurrent: number;
    publications: number;
    likes: number;
    comments: number;
  };

  viewsDaily: Array<{
    date: string;
    views: number;
  }>;

  pages: Array<{
    id: string;
    facebookPageId: string;
    name: string;
    pictureUrl: string | null;
    analyticsAvailable: boolean;
    followersCurrent: number | null;
    publications: number;
    likes: number;
    comments: number;
    views: number;
    lastCollectedAt: string | null;
  }>;
};
```

---

## 18. Agregaciones

Por Page:

```text
followersCurrent:
último snapshot

publications:
COUNT contentMetrics en rango

likes:
SUM likeCount en rango

comments:
SUM commentCount en rango

views:
SUM daily views en rango
```

Todas las Pages:

```text
followersCurrent:
SUM último followersCount de cada Page

publications:
SUM count

likes:
SUM likes

comments:
SUM comments

viewsDaily:
SUM por fecha
```

---

## 19. BigInt

No devolver Prisma `BigInt` directamente en JSON.

Convertir de forma segura antes de responder.

---

## 20. Analytics Collector

Ubicación recomendada:

```text
apps/worker/src/analytics-collector.ts
```

El Worker es always-on.

NO crear un BullMQ job por Page.

Usar timer local Postgres-driven.

Config inicial:

```env
ANALYTICS_SYNC_INTERVAL_MS=21600000
ANALYTICS_SYNC_CONCURRENCY=2
```

Esto equivale a cada 6 horas, concurrencia 2.

---

## 21. Collector singleton

Evitar overlap.

Inicialmente:

```ts
let analyticsSyncRunning = false;
```

Mejor aún: Postgres advisory lock para futuro multi-replica.

No usar Redis lock.

---

## 22. Qué sincronizar en cada ciclo

Para cada Page:

```text
followers actuales
published post metrics últimos 90 días
daily views últimos 90 días
```

Solo Pages:

```text
selectionStatus = SELECTED
accessStatus = ACTIVE
```

y analíticamente autorizadas.

---

## 23. Tokens

Reutilizar TokenVault.

Nunca duplicar criptografía.

Nunca loguear:

```text
pageToken
access_token
appsecret_proof
```

---

## 24. Pacing Meta

No lanzar 74 Pages a la vez.

Usar concurrencia 2 inicialmente.

Una Page fallida no aborta las otras.

Log final:

```json
{
  "message": "analytics_sync_completed",
  "pagesAttempted": 74,
  "pagesSucceeded": 71,
  "pagesFailed": 3,
  "durationMs": 12345
}
```

---

## 25. Persistencia

Followers/views:

```text
upsert por facebookPageId + metricDate
```

Posts:

```text
upsert por facebookPageId + providerPostId
```

Si Graph no devuelve una métrica:

NO convertir ausencia en cero automáticamente.

Distinguir:

```text
0 real
dato faltante
```

---

## 26. Freshness

Mostrar:

```text
Última actualización
```

Si el último sync es >24 h:

```text
Datos desactualizados
```

---

## 27. Sidebar

En:

```text
apps/web/components/app-shell.tsx
```

añadir:

```ts
{
  href: '/analytics',
  label: 'Analíticas',
  icon: BarChart3,
}
```

Orden:

```text
Facebook Pages
Analíticas
Nueva publicación
Calendario
Historial
Ajustes de Meta
```

---

## 28. Página frontend

Crear:

```text
apps/web/app/analytics/page.tsx
```

Usar `apps/web/lib/api.ts`.

No hacer Graph API desde el navegador.

---

## 29. UI

```text
Analíticas

[Todas las Pages ▼] [Últimos 28 días ▼]

Seguidores actuales
Publicaciones
Me gusta
Comentarios

Views por día
[line chart]

Resumen por Page
Page | Seguidores | Posts | Me gusta | Comentarios | Views
```

---

## 30. Selector de Page

Fuente:

```text
GET /facebook/pages
```

Default:

```text
Todas las Pages seleccionadas activas
```

---

## 31. Selector de período

Opciones:

```text
7 días
28 días
90 días
```

Guardar en query string:

```text
/analytics?days=28
/analytics?days=90&pageId=...
```

---

## 32. Chart

El web actual no tiene librería de charts.

Preferencia MVP:

```text
SVG line chart propio
```

Crear:

```text
apps/web/components/analytics/views-line-chart.tsx
```

Soportar:

```text
responsive
0 values
missing days
tooltip básico
```

No añadir una UI framework completa.

---

## 33. Estados UI

Loading:

```text
skeletons
```

Sin datos:

```text
Aún no hay datos de analíticas.
```

Falta permiso:

```text
Reautoriza Facebook para habilitar Analíticas.
```

Page sin acceso:

```text
Analíticas no disponibles para esta Page.
```

No mostrar `0` si realmente no hay snapshot.

---

## 34. App Review

Preparar `read_insights` para App Review/Advanced Access si aplica.

Screencast:

```text
1. login
2. Page conectada
3. abrir Analíticas
4. mostrar las cinco métricas
5. explicar que solo se usan Pages administradas por el usuario
```

Texto sugerido:

```text
Creando-Fanpage permite a administradores de Facebook Pages
visualizar métricas básicas de las Pages que administran:
seguidores actuales, volumen de publicaciones, reacciones Me gusta,
comentarios y views diarias.

Los datos se utilizan exclusivamente para mostrar un panel de
analíticas al administrador autenticado de la Page.
```

No pedir permisos adicionales que no use este MVP.

---

## 35. Data deletion

Los nuevos modelos deben usar:

```text
onDelete: Cascade
```

desde `FacebookPage`.

Revisar `DataDeletionService` y tests para confirmar que analytics también se elimina al borrar datos del usuario/workspace.

---

## 36. Tests MetaGraphClient

Casos:

```text
followers_count
published_posts paging
LIKE summary
comments summary
empty feed
cursor loop protection
daily views parse
permission error
rate limit
```

---

## 37. Tests AnalyticsService

Casos:

```text
7/28/90
workspace isolation
all pages
single page
latest followers
post count
likes sum
comments sum
views grouped by date
BigInt serialization
missing data
ACCESS_LOST exclusion
```

---

## 38. Tests Collector

Casos:

```text
1 Page success
multiple Pages
one Page fails without aborting run
token decrypt
followers upsert
views upsert
content upsert
pagination
concurrency bound
no overlapping runs
```

---

## 39. Tests frontend

Casos:

```text
loading
empty state
summary cards
period switch
page switch
views chart
permission required
stale freshness
```

---

## 40. Primer backfill

Después del deploy:

```text
backfill últimos 90 días
```

No bloquear UI mientras se recopila.

Mostrar:

```text
Estamos recopilando tus analíticas.
```

---

## 41. No usar Redis para snapshots

No crear:

```text
followers cache keys
views cache keys
74 recurring analytics jobs
```

PostgreSQL es la fuente del dashboard.

---

## 42. Orden de implementación

```text
FASE 0
Validar Graph metrics y scope actual

FASE 1
Contracts + Prisma + migration

FASE 2
MetaGraphClient analytics methods

FASE 3
AnalyticsService aggregations

FASE 4
AnalyticsCollector

FASE 5
GET /analytics

FASE 6
Sidebar + /analytics

FASE 7
Chart + table

FASE 8
Permission/reauthorization UX

FASE 9
Tests + App Review evidence

FASE 10
90-day backfill
```

---

## 43. Criterios de aceptación

```text
[ ] /analytics aparece en sidebar
[ ] Seguidores actuales funciona
[ ] Publicaciones por período funciona
[ ] Likes por período funciona
[ ] Comentarios por período funciona
[ ] Views por día funciona
[ ] 7/28/90 funciona
[ ] Todas las Pages funciona
[ ] Page individual funciona
[ ] dashboard lee PostgreSQL
[ ] frontend nunca recibe Page token
[ ] soporta 74 Pages sin Graph calls por render
```

---

## 44. Criterios Meta

```text
[ ] read_insights añadido a Login Configuration
[ ] requiredScopes actualizado
[ ] REAUTHORIZE funciona
[ ] ANALYZE task verificada
[ ] followers_count confirmado
[ ] published_posts confirmado
[ ] LIKE summary confirmado
[ ] comments summary confirmado
[ ] daily views metric confirmada
[ ] App Review preparado si aplica
```

---

## 45. Criterios técnicos

```text
[ ] migración Prisma nueva
[ ] no tocar migraciones históricas
[ ] paging completo
[ ] cursor loop protection
[ ] retries Meta acotados
[ ] collector no solapa
[ ] Page fallida no aborta run
[ ] concurrency limitada
[ ] cascade cleanup
[ ] workspace isolation
[ ] BigInt seguro
[ ] lint
[ ] typecheck
[ ] tests
[ ] API build
[ ] Worker build
[ ] Web build
```

---

## 46. Validación manual final

Comparar una Page real con Meta Business Suite:

```text
seguidores actuales
posts últimos 28 días
likes
comentarios
views por día
```

Documentar:

```text
última sync
timezone
definición exacta de cada tarjeta
```

No exigir igualdad en tiempo real porque Insights puede tener retraso.

---

## 47. Riesgo principal

El mayor riesgo es la disponibilidad/deprecación de métricas Meta.

Por eso FASE 0 es obligatoria.

Si la métrica diaria de Views no está soportada por `META_GRAPH_API_VERSION`, detener esa parte y documentar la respuesta real de Graph API.

No inventar métricas.

---

## 48. Resultado final esperado

```text
Meta Graph API
      ↓
Analytics Collector
      ↓
PostgreSQL
 ┌────┴────────────┐
 │                 │
Daily Page      Post metrics
metrics         likes/comments
 │                 │
 └──────┬──────────┘
        ↓
Nest Analytics API
        ↓
GET /analytics
        ↓
Next.js
        ↓
Analíticas
```

Dashboard final:

```text
Seguidores actuales
Publicaciones
Me gusta
Comentarios

Views por día

Resumen por Page
```

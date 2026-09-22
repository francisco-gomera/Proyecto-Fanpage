# Plan técnico detallado — MVP para programar publicaciones en Facebook Pages

> Documento de ejecución para un agente de Codex. Implementar por fases, validar cada fase y mantener este archivo actualizado con decisiones, avances y bloqueos.

## 1. Objetivo del producto

Construir una aplicación web multiusuario que permita:

1. Iniciar sesión en la aplicación y conectar una cuenta de Meta mediante Facebook Login for Business.
2. Descubrir y guardar las Facebook Pages que el usuario puede administrar.
3. Mantener esas Pages asociadas a la cuenta del usuario entre sesiones.
4. Subir una foto o un video.
5. Crear una publicación con texto, fecha, hora y zona horaria.
6. Añadir opcionalmente un “primer comentario”.
7. Publicar automáticamente el contenido en la Page elegida.
8. Publicar el primer comentario **como la propia Página**, nunca como el perfil personal del administrador.
9. Mostrar calendario, historial, estado, errores y opciones de reintento.

El MVP estará enfocado únicamente en Facebook Pages. Instagram, Reels, carruseles, aprobación editorial, analítica avanzada, IA, planes de pago y colaboración de equipos quedan fuera del alcance inicial.

## 2. Decisiones obligatorias

### 2.1 Identidad del comentario

El primer comentario se publicará con el **Page Access Token de la Page seleccionada** y el permiso `pages_manage_engagement`. El resultado esperado es que Facebook muestre la Page como autora del comentario.

No se debe usar el User Access Token para crear el comentario ni intentar publicar en nombre del perfil personal del administrador.

### 2.2 Fuente de verdad

PostgreSQL será la fuente de verdad de publicaciones, programación, intentos, resultados y errores. Redis/BullMQ solo coordinará la ejecución de trabajos.

### 2.3 Programación

La aplicación administrará el calendario en PostgreSQL y ejecutará las publicaciones con BullMQ. No dependerá de `scheduled_publish_time` de Facebook en el MVP, porque el comentario depende del ID real de la publicación y requiere una segunda operación controlada.

### 2.4 Archivos

Las fotos y videos se almacenarán en Cloudflare R2 o AWS S3. No se guardarán en PostgreSQL ni en el disco efímero de Vercel, Render o Railway.

El frontend subirá el archivo directamente mediante una URL firmada. Al publicar, el worker generará una URL de lectura nueva y de duración suficiente, o enviará el binario a Meta mediante el flujo de carga apropiado. Nunca se guardará en base de datos una URL firmada que pueda vencer antes de la fecha programada.

### 2.5 Versión de Graph API

No codificar una versión fija dispersa en el proyecto. Usar `META_GRAPH_API_VERSION` y construir la URL base desde configuración. Antes de implementar los adaptadores Meta, confirmar en la documentación oficial la versión soportada y los endpoints vigentes.

### 2.6 Identidad interna

Separar la cuenta de la aplicación (`User`) de la conexión externa (`MetaConnection`). Aunque Meta sea el único método de acceso del MVP, la sesión interna de la aplicación no debe equivaler al Page Access Token. Esto permitirá incorporar Google, email u otros proveedores más adelante.

## 3. Stack definitivo

| Capa             | Tecnología                                                 |
| ---------------- | ---------------------------------------------------------- |
| Monorepo         | pnpm workspaces + Turborepo                                |
| Frontend         | Next.js, React, TypeScript, Tailwind CSS, shadcn/ui        |
| API              | Node.js, TypeScript, NestJS                                |
| ORM              | Prisma                                                     |
| Base de datos    | PostgreSQL                                                 |
| Colas            | BullMQ                                                     |
| Broker           | Redis persistente                                          |
| Objetos          | Cloudflare R2 o AWS S3, mediante API compatible S3         |
| Integración Meta | Facebook Login for Business + Graph API                    |
| Validación       | Zod en paquetes compartidos y DTO/ValidationPipe en NestJS |
| Pruebas          | Vitest o Jest, Supertest y Playwright                      |
| Frontend hosting | Vercel                                                     |
| Backend y worker | Railway o Render como servicios separados                  |
| Observabilidad   | logs JSON, Sentry opcional y métricas de colas             |

Usar una sola herramienta por responsabilidad y evitar mezclar librerías equivalentes sin necesidad.

## 4. Arquitectura

```mermaid
flowchart TD
    U[Usuario] --> W[Next.js en Vercel]
    W --> A[NestJS API]
    W --> S3[R2 o S3]
    A --> P[(PostgreSQL)]
    A --> R[(Redis)]
    R --> K[Worker BullMQ]
    K --> P
    K --> S3
    A --> M[Meta Graph API]
    K --> M
```

Servicios desplegables:

- `web`: Next.js.
- `api`: NestJS HTTP API, OAuth/Meta callback, CRUD y generación de URLs firmadas.
- `worker`: NestJS application context sin servidor HTTP público, con procesadores BullMQ.
- `postgres`: base de datos persistente.
- `redis`: cola persistente.
- `r2/s3`: almacenamiento de medios.

## 5. Estructura del monorepo

```text
apps/
  web/
    app/
    components/
    features/
    lib/
  api/
    src/
      auth/
      meta/
      facebook-pages/
      media/
      posts/
      scheduling/
      storage/
      health/
      common/
  worker/
    src/
      processors/
      queues/
      bootstrap.ts
packages/
  database/
    prisma/schema.prisma
    prisma/migrations/
    src/
  contracts/
    src/
  config/
    src/
  eslint-config/
  tsconfig/
docs/
  meta-integration.md
  deployment.md
  runbook.md
docker-compose.yml
pnpm-workspace.yaml
turbo.json
.env.example
```

Los paquetes compartidos no deben importar código desde `apps/*`.

## 6. Modelo de datos con Prisma

El agente debe convertir el siguiente borrador en un `schema.prisma` válido, generar la migración inicial y ajustar nombres solo si existe una razón documentada.

```prisma
enum WorkspaceRole {
  OWNER
  MEMBER
}

enum MetaConnectionStatus {
  ACTIVE
  EXPIRED
  REVOKED
  ERROR
}

enum FacebookPageStatus {
  ACTIVE
  DISCONNECTED
  PERMISSION_ERROR
}

enum MediaType {
  IMAGE
  VIDEO
}

enum MediaStatus {
  PENDING_UPLOAD
  UPLOADED
  VALIDATED
  FAILED
  DELETED
}

enum PostStatus {
  DRAFT
  SCHEDULED
  QUEUED
  PUBLISHING
  PROCESSING_MEDIA
  PUBLISHED
  COMMENT_PENDING
  COMPLETED
  PUBLISH_FAILED
  COMMENT_FAILED
  CANCELLED
}

enum AttemptStep {
  PUBLISH_MEDIA
  CHECK_MEDIA_PROCESSING
  PUBLISH_FIRST_COMMENT
  RECONCILE
}

enum AttemptStatus {
  STARTED
  SUCCEEDED
  FAILED
  RETRYING
}

model User {
  id              String            @id @default(cuid())
  email           String?           @unique
  displayName     String?
  createdAt       DateTime          @default(now())
  updatedAt       DateTime          @updatedAt
  memberships     WorkspaceMember[]
  metaConnections MetaConnection[]
  auditEvents     AuditEvent[]
}

model Workspace {
  id          String            @id @default(cuid())
  name        String
  createdAt   DateTime          @default(now())
  updatedAt   DateTime          @updatedAt
  members     WorkspaceMember[]
  pages       FacebookPage[]
  posts       ScheduledPost[]
  mediaAssets MediaAsset[]
}

model WorkspaceMember {
  id          String        @id @default(cuid())
  workspaceId String
  userId      String
  role        WorkspaceRole @default(OWNER)
  createdAt   DateTime      @default(now())
  workspace   Workspace     @relation(fields: [workspaceId], references: [id], onDelete: Cascade)
  user        User          @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@unique([workspaceId, userId])
  @@index([userId])
}

model MetaConnection {
  id                    String               @id @default(cuid())
  userId                String
  metaUserId            String
  status                MetaConnectionStatus @default(ACTIVE)
  grantedScopes         String[]
  userTokenCiphertext   String
  userTokenIv           String
  userTokenAuthTag      String
  encryptionKeyVersion Int                  @default(1)
  tokenExpiresAt        DateTime?
  lastValidatedAt       DateTime?
  createdAt             DateTime             @default(now())
  updatedAt             DateTime             @updatedAt
  user                  User                 @relation(fields: [userId], references: [id], onDelete: Cascade)
  pages                 FacebookPage[]

  @@unique([userId, metaUserId])
  @@index([status])
}

model FacebookPage {
  id                    String             @id @default(cuid())
  workspaceId           String
  metaConnectionId      String
  facebookPageId        String
  name                  String
  pictureUrl            String?
  status                FacebookPageStatus @default(ACTIVE)
  grantedTasks          String[]
  pageTokenCiphertext   String
  pageTokenIv           String
  pageTokenAuthTag      String
  encryptionKeyVersion Int                @default(1)
  tokenExpiresAt        DateTime?
  lastSyncedAt          DateTime?
  createdAt             DateTime            @default(now())
  updatedAt             DateTime            @updatedAt
  workspace             Workspace           @relation(fields: [workspaceId], references: [id], onDelete: Cascade)
  metaConnection        MetaConnection      @relation(fields: [metaConnectionId], references: [id], onDelete: Cascade)
  posts                 ScheduledPost[]

  @@unique([workspaceId, facebookPageId])
  @@index([metaConnectionId])
  @@index([status])
}

model MediaAsset {
  id            String       @id @default(cuid())
  workspaceId   String
  type          MediaType
  status        MediaStatus  @default(PENDING_UPLOAD)
  storageBucket String
  storageKey    String       @unique
  originalName  String
  mimeType      String
  sizeBytes     BigInt
  checksum      String?
  width         Int?
  height        Int?
  durationMs    Int?
  createdAt     DateTime     @default(now())
  updatedAt     DateTime     @updatedAt
  workspace     Workspace    @relation(fields: [workspaceId], references: [id], onDelete: Cascade)
  posts         ScheduledPost[]

  @@index([workspaceId, status])
}

model ScheduledPost {
  id                   String               @id @default(cuid())
  workspaceId          String
  facebookPageId       String
  mediaAssetId         String
  message              String
  firstComment         String?
  status               PostStatus           @default(DRAFT)
  scheduledFor         DateTime?
  timezone             String
  revision             Int                  @default(1)
  facebookObjectId     String?
  facebookPostId       String?
  facebookCommentId    String?
  facebookPermalink    String?
  publishedAt          DateTime?
  commentPublishedAt   DateTime?
  lastErrorCode        String?
  lastErrorMessage     String?
  cancelledAt          DateTime?
  createdAt            DateTime             @default(now())
  updatedAt            DateTime             @updatedAt
  workspace            Workspace            @relation(fields: [workspaceId], references: [id], onDelete: Cascade)
  facebookPage         FacebookPage         @relation(fields: [facebookPageId], references: [id], onDelete: Restrict)
  mediaAsset           MediaAsset            @relation(fields: [mediaAssetId], references: [id], onDelete: Restrict)
  attempts             PublicationAttempt[]

  @@index([workspaceId, scheduledFor])
  @@index([status, scheduledFor])
  @@index([facebookPageId, status])
}

model PublicationAttempt {
  id              String        @id @default(cuid())
  scheduledPostId String
  step            AttemptStep
  status          AttemptStatus
  attemptNumber   Int
  providerRequestId String?
  errorCode       String?
  errorMessage    String?
  safeResponse    Json?
  startedAt       DateTime      @default(now())
  finishedAt      DateTime?
  post            ScheduledPost @relation(fields: [scheduledPostId], references: [id], onDelete: Cascade)

  @@unique([scheduledPostId, step, attemptNumber])
  @@index([scheduledPostId, step, status])
}

model AuditEvent {
  id          String   @id @default(cuid())
  actorUserId String?
  workspaceId String?
  action      String
  entityType  String
  entityId    String?
  metadata    Json?
  createdAt   DateTime @default(now())
  actor       User?    @relation(fields: [actorUserId], references: [id], onDelete: SetNull)

  @@index([workspaceId, createdAt])
  @@index([actorUserId, createdAt])
}
```

Notas de implementación:

- `scheduledFor` siempre se guarda en UTC. `timezone` contiene una zona IANA como `America/Mexico_City` para reconstrucción y visualización.
- Una publicación del MVP tiene exactamente un `MediaAsset`. Diseñar contratos para permitir múltiples medios más adelante, pero no implementar carruseles ahora.
- `message` puede ser vacío si Meta permite ese tipo de publicación; validar la combinación en el servicio de dominio.
- No guardar respuestas de Meta completas si contienen tokens o datos innecesarios. `safeResponse` debe ser una versión filtrada.
- Si Prisma o PostgreSQL no aceptan alguna declaración tal como está, corregirla conservando la semántica y documentar la diferencia.

## 7. Autenticación, sesión y autorización

### 7.1 Flujo

1. El frontend inicia Facebook Login for Business con `state` criptográficamente aleatorio y la configuración definida en Meta.
2. El backend recibe el resultado del flujo, valida `state`, origen, app ID y token/código.
3. El backend valida el token con Meta y comprueba identidad, aplicación, vencimiento y permisos.
4. Si el usuario es nuevo, crea `User`, `Workspace` y `WorkspaceMember(OWNER)` en una transacción.
5. Crea o actualiza `MetaConnection` con el token cifrado.
6. Emite una sesión propia de la aplicación mediante cookie `HttpOnly`, `Secure`, `SameSite=Lax` o más estricta según el flujo.
7. El frontend nunca recibe los Page Access Tokens persistidos.

### 7.2 Autorización interna

Todo endpoint que reciba `workspaceId`, `pageId`, `postId` o `mediaId` debe comprobar pertenencia al workspace autenticado. Nunca confiar en IDs enviados por el navegador sin validar ownership.

### 7.3 Permisos Meta previstos

Solicitar solo los permisos necesarios y confirmar sus requisitos en la documentación oficial al implementar:

- `pages_show_list`
- `pages_read_engagement`
- `pages_manage_posts`
- `pages_manage_engagement`

Preparar Advanced Access/App Review para usuarios externos. Durante desarrollo, probar con usuarios y Pages que tengan roles permitidos en la app de Meta.

### 7.4 Sincronización de Pages

El adaptador Meta debe obtener la lista de Pages administrables, sus tareas/capacidades y Page Access Tokens. Para cada Page:

- hacer `upsert` por `workspaceId + facebookPageId`;
- cifrar el token antes de persistirlo;
- actualizar nombre, imagen, capacidades y `lastSyncedAt`;
- no borrar automáticamente una Page que ya no aparezca; marcarla `DISCONNECTED` para preservar historial;
- reactivar una Page si vuelve a estar disponible.

## 8. Cifrado y seguridad de tokens

Implementar un `TokenVaultService` compartido por API y worker:

- algoritmo autenticado: AES-256-GCM o libsodium secretbox;
- clave de 32 bytes suministrada por secreto de entorno;
- IV/nonce único por cifrado;
- autenticación verificada antes de usar texto plano;
- versión de clave persistida para permitir rotación;
- texto plano solo en memoria durante la llamada a Meta;
- nunca registrar token, ciphertext completo, URL firmada o cabecera `Authorization`.

Variables sugeridas:

```text
TOKEN_ENCRYPTION_KEY_V1=
TOKEN_ENCRYPTION_ACTIVE_VERSION=1
META_APP_ID=
META_APP_SECRET=
META_LOGIN_CONFIGURATION_ID=
META_GRAPH_API_VERSION=
META_REDIRECT_URI=
```

Añadir `appsecret_proof` en llamadas server-to-server si la documentación vigente lo recomienda para el flujo seleccionado.

## 9. Almacenamiento S3/R2

Crear una interfaz `ObjectStoragePort` y un adaptador S3-compatible para cambiar entre R2 y S3 solo mediante configuración.

### 9.1 Flujo de subida

1. `POST /media/presign` recibe nombre, MIME y tamaño.
2. El backend valida tipo y límite, crea `MediaAsset(PENDING_UPLOAD)` y genera una clave no predecible:
   `workspaces/{workspaceId}/media/{mediaId}/{uuid}.{ext}`.
3. Devuelve una URL firmada de subida con vencimiento corto y las cabeceras obligatorias.
4. El navegador sube directamente al bucket.
5. `POST /media/:id/complete` ejecuta `HEAD`, valida tamaño, tipo y existencia, y marca `UPLOADED`/`VALIDATED`.
6. Si corresponde, un job obtiene metadatos de imagen/video sin bloquear el request HTTP.

### 9.2 Reglas

- Bucket privado.
- CORS limitado al dominio del frontend.
- Validar MIME declarado y firma/magic bytes cuando sea viable.
- Límites de tamaño configurables y alineados con los límites vigentes de Meta.
- URLs de lectura firmadas generadas justo antes de publicar.
- Para videos grandes, implementar la carga reanudable de Meta si el endpoint vigente la requiere o resulta más robusto.
- Política de retención: no borrar medios de publicaciones activas; permitir limpieza diferida de uploads huérfanos.

## 10. API HTTP del MVP

Prefijo sugerido: `/v1`.

### Sesión y Meta

```text
POST   /v1/auth/meta/start
GET    /v1/auth/meta/callback
POST   /v1/auth/logout
GET    /v1/me
GET    /v1/meta/connection
POST   /v1/meta/connection/refresh
DELETE /v1/meta/connection
```

### Pages

```text
GET    /v1/facebook/pages
POST   /v1/facebook/pages/sync
GET    /v1/facebook/pages/:pageId
PATCH  /v1/facebook/pages/:pageId
```

### Medios

```text
POST   /v1/media/presign
POST   /v1/media/:mediaId/complete
GET    /v1/media/:mediaId
DELETE /v1/media/:mediaId
```

### Publicaciones

```text
POST   /v1/posts
GET    /v1/posts
GET    /v1/posts/:postId
PATCH  /v1/posts/:postId
DELETE /v1/posts/:postId
POST   /v1/posts/:postId/schedule
POST   /v1/posts/:postId/publish-now
POST   /v1/posts/:postId/cancel
POST   /v1/posts/:postId/reschedule
POST   /v1/posts/:postId/retry-publish
POST   /v1/posts/:postId/retry-comment
```

Filtros de `GET /posts`: rango de fechas, Page, estado y cursor. Usar paginación por cursor; no devolver listas ilimitadas.

Ejemplo de creación:

```json
{
  "facebookPageId": "internal-page-cuid",
  "mediaAssetId": "media-cuid",
  "message": "Texto de la publicación",
  "firstComment": "Primer comentario opcional",
  "scheduledFor": "2026-10-15T15:00:00.000Z",
  "timezone": "America/Bogota"
}
```

## 11. Diseño de módulos NestJS

- `AuthModule`: sesión interna, guards, callback y cookies.
- `MetaModule`: cliente HTTP, validación de tokens, errores normalizados y adaptador Graph API.
- `FacebookPagesModule`: sincronización, persistencia y permisos.
- `StorageModule`: interfaz y adaptador S3/R2.
- `MediaModule`: presign, validación y ciclo de vida.
- `PostsModule`: reglas de dominio y CRUD.
- `SchedulingModule`: creación, sustitución y cancelación de jobs.
- `QueuesModule`: nombres, payloads versionados y configuración BullMQ.
- `CryptoModule`: cifrado de tokens.
- `PrismaModule`: conexión y transacciones.
- `HealthModule`: `/health/live` y `/health/ready`.

El `MetaGraphClient` debe ser la única capa que conozca rutas HTTP de Meta. Controladores, servicios de posts y workers no deben construir URLs de Graph API directamente.

## 12. BullMQ y máquina de estados

### 12.1 Colas

```text
facebook-publishing
  publish-media
  check-media-processing
  publish-first-comment

maintenance
  reconcile-scheduled-posts
  validate-meta-connections
  cleanup-orphan-media
```

Payload mínimo y versionado:

```ts
type PublishMediaJobV1 = {
  version: 1;
  postId: string;
  revision: number;
};
```

No incluir tokens, mensajes completos ni URLs firmadas en el payload del job.

### 12.2 IDs deterministas

```text
publish:{postId}:{revision}
process:{postId}:{revision}
comment:{postId}:{revision}
```

La `revision` aumenta cuando una publicación programada cambia materialmente. Un job antiguo debe leer la revisión actual y terminar sin efecto si ya quedó obsoleto.

### 12.3 Flujo feliz

```mermaid
stateDiagram-v2
    [*] --> SCHEDULED
    SCHEDULED --> QUEUED
    QUEUED --> PUBLISHING
    PUBLISHING --> PROCESSING_MEDIA: video aún no listo
    PROCESSING_MEDIA --> PUBLISHED
    PUBLISHING --> PUBLISHED: foto o video listo
    PUBLISHED --> COMMENT_PENDING: hay comentario
    PUBLISHED --> COMPLETED: no hay comentario
    COMMENT_PENDING --> COMPLETED
```

### 12.4 Fallos parciales

- Si falla la publicación después de agotar reintentos: `PUBLISH_FAILED`.
- Si la publicación existe pero falla el comentario: `COMMENT_FAILED`. No volver a publicar el contenido principal.
- `retry-comment` reutiliza `facebookObjectId`/`facebookPostId` y solo repite el comentario.
- Si una respuesta es ambigua por timeout, intentar reconciliar con Meta antes de crear una segunda publicación. No asumir que timeout significa “no publicado”.

### 12.5 Reintentos

Punto de partida:

```ts
{
  attempts: 5,
  backoff: { type: 'exponential', delay: 5000 },
  removeOnComplete: { age: 86400, count: 1000 },
  removeOnFail: false
}
```

Clasificar errores:

- reintentables: timeout, red, 429, 5xx y procesamiento incompleto;
- no reintentables: permisos ausentes, token inválido confirmado, archivo incompatible y payload rechazado;
- requieren reconexión: token revocado/expirado o Page ya no administrable.

Aplicar jitter y respetar `Retry-After` cuando esté disponible.

### 12.6 Idempotencia

Antes de publicar, el worker debe adquirir lógicamente el trabajo mediante una actualización condicional de estado/revisión. Si `facebookObjectId` ya existe, no crear otro post.

Cada intento se registra en `PublicationAttempt`. Las escrituras de estado importantes deben ir en transacciones de PostgreSQL. El job de reconciliación consulta periódicamente:

```sql
status IN ('SCHEDULED', 'QUEUED')
AND scheduled_for <= NOW()
```

y vuelve a encolar mediante ID determinista lo que falte.

## 13. Adaptador de publicación en Meta

Crear una interfaz estable:

```ts
interface FacebookPublisher {
  publishPhoto(input: PublishPhotoInput): Promise<PublishedObject>;
  publishVideo(input: PublishVideoInput): Promise<PublishedObject>;
  getVideoStatus(input: GetVideoStatusInput): Promise<VideoProcessingStatus>;
  publishPageComment(input: PublishCommentInput): Promise<PublishedComment>;
  getPermalink(input: GetPermalinkInput): Promise<string | null>;
}
```

Reglas:

1. Resolver la Page interna y descifrar su Page Access Token dentro del worker.
2. Generar URL firmada de lectura fresca o iniciar upload del binario.
3. Publicar foto/video por el endpoint oficial vigente.
4. Persistir el ID devuelto antes de encolar el comentario.
5. Para video, comprobar procesamiento si el flujo no devuelve disponibilidad inmediata.
6. Crear el comentario sobre el objeto/post correcto con el **mismo Page Access Token**.
7. Persistir `facebookCommentId` y `commentPublishedAt`.
8. Consultar/permanecer con el permalink cuando sea posible.

No asumir que todos los tipos de publicación devuelven IDs con el mismo formato. Normalizar en `PublishedObject`:

```ts
type PublishedObject = {
  objectId: string;
  postId?: string;
  providerRequestId?: string;
  processingRequired: boolean;
};
```

La prueba E2E obligatoria debe verificar visualmente o mediante un campo oficial disponible que el primer comentario aparece firmado por la Page.

## 14. Interfaz web

### Rutas

```text
/login
/onboarding/facebook
/pages
/calendar
/posts/new
/posts/[id]
/history
/settings/facebook
```

### Pantallas mínimas

#### Pages

- estado de conexión con Meta;
- botón conectar/reconectar;
- sincronizar Pages;
- nombre, foto y estado de cada Page;
- mensaje claro si faltan permisos.

#### Composer

- selector de Page;
- uploader con progreso;
- preview de foto/video;
- texto principal;
- primer comentario opcional con explicación “se publicará como la Página”;
- selector de fecha, hora y zona horaria;
- publicar ahora o programar;
- validación de longitud/tipo basada en límites configurados y confirmados.

#### Calendario

- vistas mes/semana o lista para el MVP;
- filtro por Page y estado;
- abrir detalle y reprogramar;
- fechas presentadas en la zona horaria elegida.

#### Historial/detalle

- estado separado de publicación y comentario;
- fecha programada y real;
- enlace a Facebook cuando exista;
- error sanitizado y acción recomendada;
- reintentar solo el paso que falló.

### UX de estados

No mostrar un único “Falló” para todo. Distinguir:

- publicación fallida;
- publicación exitosa, comentario pendiente;
- publicación exitosa, comentario fallido;
- completado;
- requiere reconectar Facebook.

## 15. Validación y reglas de negocio

- La fecha programada debe estar en el futuro con un margen configurable, excepto “publicar ahora”.
- Una Page debe estar `ACTIVE` y pertenecer al workspace.
- El medio debe estar `VALIDATED` y pertenecer al mismo workspace.
- Solo `DRAFT`, `SCHEDULED` o estados fallidos compatibles pueden editarse.
- Después de `PUBLISHING`, no permitir cambios destructivos al contenido.
- Cancelar elimina o invalida el job futuro, pero conserva el registro.
- Reprogramar incrementa `revision` y crea un nuevo job determinista.
- No crear comentario si `firstComment` está vacío después de trim.
- Sanitizar nombres de archivo; no usar el nombre original como storage key.

## 16. Manejo de errores de Meta

Crear un error interno normalizado:

```ts
type MetaApiError = {
  category: 'AUTH' | 'PERMISSION' | 'RATE_LIMIT' | 'VALIDATION' | 'TRANSIENT' | 'UNKNOWN';
  code?: string;
  subcode?: string;
  isTransient: boolean;
  userMessage: string;
  providerRequestId?: string;
};
```

Guardar información suficiente para soporte sin exponer secretos. El frontend recibe mensajes accionables, por ejemplo:

- “Reconecta Facebook para renovar el acceso.”
- “Esta Page ya no concede permiso para publicar.”
- “El video todavía se está procesando; volveremos a comprobarlo.”
- “La publicación se creó, pero el primer comentario falló. Puedes reintentar solo el comentario.”

## 17. Observabilidad y operación

### Logs

Logs JSON con:

- `requestId`, `jobId`, `postId`, `workspaceId`;
- paso y duración;
- estado anterior/nuevo;
- código de error normalizado;
- request ID de Meta cuando exista.

Nunca incluir tokens, cookies, secretos, binarios, textos privados completos ni URLs firmadas.

### Métricas mínimas

- jobs completados/fallidos por tipo;
- latencia desde `scheduledFor` hasta `publishedAt`;
- número de publicaciones en cada estado;
- reintentos por categoría;
- conexiones Meta expiradas;
- comentario exitoso/fallido.

### Alertas

- cola detenida o sin workers;
- acumulación de jobs atrasados;
- tasa elevada de 401/403/429/5xx de Meta;
- fallos de conexión a PostgreSQL/Redis/S3;
- reconciliador detecta publicaciones vencidas repetidamente.

`Bull Board` puede utilizarse solo detrás de autenticación administrativa fuerte y nunca de forma pública.

## 18. Pruebas

### Unitarias

- cifrado/descifrado y rechazo de auth tag inválido;
- máquina de estados;
- conversión de zona horaria a UTC;
- clasificación de errores Meta;
- validación de reglas de posts;
- generación de IDs de job y revisión.

### Integración

- repositorios Prisma con PostgreSQL real de prueba;
- BullMQ con Redis real de prueba;
- S3/R2 mediante un emulador compatible o bucket de prueba;
- cliente Meta con HTTP simulado y fixtures sanitizados;
- sesión, ownership y protección contra acceso entre workspaces.

### E2E automatizadas

- conectar/simular conexión y listar Pages;
- subir archivo y completar media;
- crear, editar, programar, cancelar y reprogramar;
- publicar ahora;
- fallo de comentario que no duplica el post;
- retry de comentario;
- job antiguo ignorado por revisión nueva;
- reinicio de Redis/worker seguido de reconciliación.

### E2E manual con Meta real

Usar una Page de prueba controlada:

1. Login y conexión.
2. Sincronización de Page.
3. Publicación de foto.
4. Confirmación del primer comentario como Page.
5. Publicación de video y espera de procesamiento.
6. Confirmación del comentario como Page.
7. Prueba de token revocado.
8. Evidencias para App Review.

No afirmar que la integración está terminada mientras estas pruebas manuales estén pendientes; marcarlas claramente como `MANUAL_VERIFICATION_REQUIRED`.

## 19. Seguridad y cumplimiento

- HTTPS en todos los entornos compartidos.
- CORS con allowlist exacta.
- Cookies seguras y protección CSRF para mutaciones.
- `state` y nonce en OAuth/Login for Business.
- Rate limiting en login, presign y publicación inmediata.
- Helmet/CSP donde aplique.
- Validación global con whitelist y rechazo de propiedades desconocidas.
- Queries siempre limitadas al workspace.
- Secretos solo en variables protegidas del proveedor.
- Dependencias auditadas y actualizadas.
- Política de privacidad, términos y URL pública de eliminación de datos.
- Implementar el callback/procedimiento de eliminación de datos requerido por Meta.
- Auditoría para conectar/desconectar, sincronizar, publicar, cancelar y reintentar.
- Backups de PostgreSQL y política de restauración probada.

## 20. App Review de Meta

Preparar desde el comienzo:

- app de Meta configurada con el caso de uso correcto;
- negocio/verificación cuando corresponda;
- dominios y redirect URIs exactos;
- privacidad, términos y eliminación de datos accesibles públicamente;
- permisos mínimos y explicación de uso;
- usuario revisor y Page/datos de prueba si Meta los solicita;
- video de revisión sin cortes que muestre:
  1. login;
  2. conexión de Facebook;
  3. listado de Pages;
  4. selección de Page;
  5. carga de foto/video;
  6. programación o publicación;
  7. post visible en Facebook;
  8. comentario visible como Page;
  9. desconexión/eliminación de datos.

Registrar en `docs/meta-integration.md` las URLs oficiales, versión de Graph API, permisos aprobados, endpoints comprobados y fecha de verificación. No basar decisiones finales en tutoriales de terceros.

## 21. Configuración de entornos

`.env.example` debe contener nombres sin valores reales:

```text
NODE_ENV=
WEB_URL=
API_URL=
DATABASE_URL=
REDIS_URL=
SESSION_SECRET=

META_APP_ID=
META_APP_SECRET=
META_LOGIN_CONFIGURATION_ID=
META_GRAPH_API_VERSION=
META_REDIRECT_URI=

TOKEN_ENCRYPTION_KEY_V1=
TOKEN_ENCRYPTION_ACTIVE_VERSION=1

OBJECT_STORAGE_PROVIDER=r2
OBJECT_STORAGE_ENDPOINT=
OBJECT_STORAGE_REGION=auto
OBJECT_STORAGE_BUCKET=
OBJECT_STORAGE_ACCESS_KEY_ID=
OBJECT_STORAGE_SECRET_ACCESS_KEY=

SENTRY_DSN=
LOG_LEVEL=info
```

Validar configuración al arrancar. API y worker deben fallar rápido si falta un secreto obligatorio.

## 22. Despliegue

### Frontend

- Vercel.
- Configurar `WEB_URL` y `API_URL`.
- No almacenar secretos de Meta que solo corresponden al backend.

### API y worker

- Railway o Render, dos servicios desde el mismo monorepo.
- API ejecuta el servidor HTTP.
- Worker ejecuta solo consumidores BullMQ y tareas repetibles.
- Ambos comparten `DATABASE_URL`, `REDIS_URL`, cifrado, Meta y storage.
- Health checks distintos.

### Migraciones

- Ejecutar `prisma migrate deploy` como release/predeploy job único.
- No ejecutar migraciones concurrentemente en todas las réplicas.
- Seed solo para desarrollo/pruebas; nunca insertar tokens reales.

### Redis

- Persistente, con autenticación/TLS si el proveedor lo ofrece.
- Configurar BullMQ según requisitos de `maxmemory-policy`; evitar una política que elimine claves de cola silenciosamente.

## 23. Fases de implementación y criterios de aceptación

### Fase 0 — Descubrimiento y decisiones verificadas

Tareas:

- Confirmar versión vigente de Graph API.
- Confirmar configuración exacta de Facebook Login for Business.
- Confirmar endpoints de Pages, fotos, videos, estado de procesamiento y comentarios.
- Confirmar límites de archivo y formato.
- Elegir R2 o S3 para el primer despliegue.
- Crear `docs/meta-integration.md` con fuentes oficiales y fecha.

Criterio de aceptación:

- No quedan decisiones externas críticas basadas en memoria o endpoints supuestos.

### Fase 1 — Monorepo e infraestructura local

Tareas:

- Crear pnpm/Turborepo.
- Crear apps `web`, `api`, `worker` y paquetes compartidos.
- Docker Compose para PostgreSQL, Redis y storage local compatible.
- ESLint, Prettier, TypeScript strict, pruebas y CI.
- Configuración validada y `.env.example`.

Criterio de aceptación:

- `pnpm lint`, `pnpm typecheck`, `pnpm test` y `pnpm build` pasan desde la raíz.

### Fase 2 — Prisma y sesión interna

Tareas:

- Implementar schema y migración.
- PrismaModule y repositorios.
- Flujo de sesión/cookies.
- Guard de autenticación y workspace.
- Crear usuario/workspace en primera autenticación.

Criterio de aceptación:

- Un usuario autenticado solo puede leer/escribir recursos de su workspace.

### Fase 3 — Conexión Meta y Pages persistentes

Tareas:

- Login for Business start/callback.
- Validación e intercambio de credenciales según documentación.
- `TokenVaultService` y tests.
- Sincronización/upsert de Pages.
- UI de onboarding y `/pages`.
- Reconexión y desconexión.

Criterio de aceptación:

- Al cerrar sesión y volver a entrar, las Pages permanecen guardadas; ningún token llega al navegador o a logs.

### Fase 4 — S3/R2 y medios

Tareas:

- Puerto y adaptador de object storage.
- Presign directo, `complete`, HEAD y validación.
- Uploader con progreso.
- Preview y limpieza de huérfanos.

Criterio de aceptación:

- Una foto y un video válidos se suben directamente al bucket privado y quedan asociados al workspace.

### Fase 5 — CRUD de posts y calendario

Tareas:

- Contratos/DTOs y reglas.
- Crear, editar, listar, detalle, cancelar y reprogramar.
- Composer, calendario/lista e historial.
- UTC + zona IANA y pruebas DST.

Criterio de aceptación:

- El usuario puede preparar una publicación completa con primer comentario sin llamar todavía a Meta.

### Fase 6 — Scheduler resiliente

Tareas:

- Configurar BullMQ, IDs deterministas y payload versionado.
- Programar, cancelar, reprogramar y publicar ahora.
- Lock lógico/idempotencia.
- Reconciliador periódico.
- Estados e intentos persistidos.

Criterio de aceptación:

- Reiniciar API, worker o Redis no causa publicaciones duplicadas; el reconciliador recupera trabajo vencido.

### Fase 7 — Publicación de foto y primer comentario

Tareas:

- Implementar `publishPhoto`.
- Guardar ID antes del siguiente job.
- Implementar `publishPageComment` con Page Access Token.
- Retry separado del comentario.
- Permalink y errores normalizados.

Criterio de aceptación:

- Foto real publicada en Page de prueba y primer comentario visible con la Page como autora.

### Fase 8 — Publicación de video

Tareas:

- Implementar carga simple/reanudable según documentación y tamaño.
- Estado `PROCESSING_MEDIA` y polling con backoff.
- Publicar comentario solo cuando el objeto acepte comentarios.
- Manejar timeout y reconciliación.

Criterio de aceptación:

- Video real publicado, procesado y comentado por la Page sin bloquear un worker con esperas largas.

### Fase 9 — Hardening, UX y observabilidad

Tareas:

- Rate limits, CSRF, CORS, headers y auditoría.
- Logs estructurados, métricas y alertas.
- UI de errores y reconexión.
- Suite E2E y casos de fallo.
- Retención/limpieza y runbook.

Criterio de aceptación:

- Los fallos son diagnosticables y recuperables sin duplicar el contenido principal.

### Fase 10 — Staging, App Review y producción

Tareas:

- Desplegar web/API/worker/DB/Redis/R2.
- Ejecutar migraciones y smoke tests.
- Completar privacidad, eliminación de datos y evidencias.
- Enviar permisos a App Review.
- Probar backups y rollback.

Criterio de aceptación:

- Flujo completo aprobado en staging; checklist de producción y pasos pendientes de Meta documentados.

## 24. Definition of Done global

El MVP solo se considera terminado cuando:

- Pages quedan guardadas por usuario/workspace.
- Tokens están cifrados y nunca expuestos al frontend/logs.
- Foto y video funcionan con Meta real.
- Primer comentario se publica como la Page.
- Programación sobrevive reinicios y posee reconciliación.
- Reintentos no duplican posts.
- Un fallo del comentario no vuelve a publicar el contenido.
- Estados y errores son visibles para el usuario.
- Lint, typecheck, unit, integración, E2E y build pasan.
- Health checks y observabilidad están operativos.
- Despliegue y rollback están documentados.
- Requisitos y estado de App Review están documentados.

## 25. Instrucciones específicas para el agente de Codex

1. Leer este documento completo antes de editar código.
2. Inspeccionar el repositorio y respetar cualquier `AGENTS.md` existente.
3. Ejecutar una fase a la vez; no construir UI final antes de establecer contratos y modelo.
4. Antes de implementar Meta, consultar documentación oficial vigente y registrar decisiones en `docs/meta-integration.md`.
5. Mantener Graph API detrás de `MetaGraphClient` y almacenamiento detrás de `ObjectStoragePort`.
6. No guardar ni imprimir tokens reales. Añadir tests que verifiquen redacción de secretos.
7. Usar migraciones Prisma, no `db push`, para cambios compartidos.
8. Después de cada fase ejecutar format, lint, typecheck, tests y build relevantes.
9. Entregar un resumen por fase con archivos cambiados, comandos ejecutados, resultados y verificaciones manuales pendientes.
10. Si falta una credencial o aprobación de Meta, continuar con adaptadores probados y marcar la verificación real como bloqueada; no inventar un resultado exitoso.
11. No ampliar el alcance a Instagram, analítica o equipos hasta completar la Definition of Done del MVP.
12. En cualquier ambigüedad que pueda causar duplicación de publicaciones, pérdida de datos o exposición de tokens, detenerse y pedir decisión.

## 26. Checklist inicial para copiar a issues

- [ ] Fase 0: endpoints, versión y permisos Meta verificados.
- [ ] Monorepo y CI creados.
- [ ] PostgreSQL/Prisma y primera migración.
- [ ] Sesión interna y guards de workspace.
- [ ] Cifrado de tokens con rotación versionada.
- [ ] Facebook Login for Business.
- [ ] Sincronización y persistencia de Pages.
- [ ] Adaptador S3/R2 y subida directa.
- [ ] CRUD de publicaciones.
- [ ] Composer y calendario.
- [ ] BullMQ, jobs deterministas y reconciliador.
- [ ] Publicación de foto.
- [ ] Primer comentario como Page.
- [ ] Publicación y procesamiento de video.
- [ ] Retries separados e idempotencia.
- [ ] Historial, estados y errores accionables.
- [ ] Suite de pruebas completa.
- [ ] Seguridad, logs, métricas y alertas.
- [ ] Staging y prueba real con Page controlada.
- [ ] Material de Meta App Review.
- [ ] Producción, backups y rollback.

## 27. Referencias oficiales a verificar durante la implementación

- Pages API: <https://developers.facebook.com/documentation/pages-api>
- Publicación de posts en Pages: <https://developers.facebook.com/documentation/pages-api/posts>
- Administración y tokens de Pages: <https://developers.facebook.com/documentation/pages-api/manage-pages>
- Comentarios de objetos: <https://developers.facebook.com/docs/graph-api/reference/object/comments/>
- Fotos de Page: <https://developers.facebook.com/docs/graph-api/reference/page/photos/>
- Video API: <https://developers.facebook.com/documentation/video-api/overview>
- Publicación de video: <https://developers.facebook.com/documentation/video-api/guides/publishing>
- Referencia de permisos: <https://developers.facebook.com/docs/permissions/>

Estas referencias son puntos de entrada. El agente debe confirmar sus detalles y la versión vigente en la fecha de implementación.

---

## 28. Estado de ejecución (2026-09-22)

- [x] Fase 0 documentada en `docs/meta-integration.md`. La consulta oficial devolvió HTTP 429; versión, límites y endpoints reales quedan `MANUAL_VERIFICATION_REQUIRED` y no se inventaron.
- [x] Fase 1: monorepo pnpm/Turborepo, CI, TypeScript strict, Docker Compose con PostgreSQL/Redis/LocalStack y configuración validada.
- [x] Fase 2: esquema Prisma, migración inicial, sesión propia y guard de workspace.
- [x] Fase 3 (código): OAuth con state de un solo uso, validación de app/scopes, AES-256-GCM versionado, sync persistente de Pages y UI. Prueba con Meta real pendiente.
- [x] Fase 4 (código): puerto S3, presign directo, HEAD/validación, uploader y preview. Prueba con bucket desplegado pendiente.
- [x] Fase 5: CRUD, filtros/cursor, composer, calendario/lista, historial y zona IANA.
- [x] Fase 6 (código): BullMQ, IDs deterministas, revisiones, lock lógico, estados, intentos y reconciliador. Prueba de reinicio con servicios reales pendiente.
- [x] Fases 7 y 8 (adaptadores): foto, video, polling y comentario separado con Page Access Token. Aceptación real pendiente de credenciales/Page.
- [x] Fase 9 parcial: ownership, CORS/origin, Helmet, rate limit, auditoría, logs de worker, estados accionables, callback de eliminación y unit tests. Métricas/alertas del proveedor y E2E con infraestructura siguen pendientes.
- [ ] Fase 10: requiere cuentas de hosting, secretos, dominio, revisión legal, Meta App Review y Page controlada.

Verificaciones locales completadas: Prisma schema/generate y migración sobre PostgreSQL 17, Redis (`PONG`), bucket S3 en LocalStack, health checks de API, arranque del worker, lint, typecheck por paquete, 10 unit tests y builds de API, worker y Next.js. Consultar `docs/deployment.md` y `docs/runbook.md` para los pasos externos.

### Actualización de registro Facebook y resincronización (2026-09-22)

- [x] Identidad federada separada en `AuthIdentity`, con backfill transaccional y protección ante identidades Meta duplicadas.
- [x] OAuth distingue alta/login de reconexión; la reconexión autenticada valida que no cambie la identidad Meta.
- [x] Estados independientes de selección (`AVAILABLE`, `SELECTED`, `DISABLED`) y acceso (`ACTIVE`, `ACCESS_LOST`, `TOKEN_ERROR`).
- [x] Sincronización paginada, lock durable por conexión, historial `PageSyncRun`, recuperación de Pages y marcado seguro de ausentes solo tras completar el listado remoto.
- [x] Onboarding de selección, administración de Pages, reconexión y composer restringido a Pages seleccionadas y activas.
- [x] DTO público sin material de tokens y worker protegido contra publicación en Pages no publicables.
- [x] Migración validada con fixture de datos del esquema anterior.
- [ ] Verificación E2E con una cuenta Meta y Pages reales; sigue dependiendo de credenciales, permisos aprobados y App Review.

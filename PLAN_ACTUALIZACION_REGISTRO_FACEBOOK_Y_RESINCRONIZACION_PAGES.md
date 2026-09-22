# Plan de actualización — Registro con Facebook, onboarding y resincronización de Pages

> Documento de ejecución para el agente de Codex encargado de actualizar el proyecto existente. Este documento complementa el plan técnico principal del publicador de Facebook Pages.

## 1. Objetivo de esta actualización

Modificar el producto para que el flujo principal sea similar al de Fanpage Karma:

1. Una persona pulsa **Continuar con Facebook**.
2. Se autentica exclusivamente en el diálogo oficial de Meta.
3. Acepta los permisos necesarios para administrar Facebook Pages.
4. El backend crea automáticamente su cuenta interna si todavía no existe.
5. El backend descubre y guarda todas las Pages disponibles para ese perfil.
6. La persona selecciona inicialmente cuáles Pages quiere activar en la aplicación.
7. En accesos posteriores, el mismo perfil de Facebook abre siempre la misma cuenta interna.
8. Desde la sección Pages puede resincronizar, descubrir Pages nuevas y seleccionarlas.
9. Si Meta no concede acceso a una Page nueva o el token deja de ser válido, puede reautorizar la conexión sin crear una cuenta nueva.

La aplicación nunca debe solicitar, recibir ni almacenar la contraseña de Facebook. El usuario introduce sus credenciales únicamente en páginas y diálogos oficiales de Meta.

## 2. Resultado funcional esperado

### Usuario nuevo

```text
Landing
→ Continuar con Facebook
→ Consentimiento de Meta
→ Backend valida identidad y permisos
→ Crear User + AuthIdentity + Workspace + MetaConnection
→ Descargar y persistir Pages
→ Mostrar selector de Pages
→ Usuario selecciona algunas
→ Dashboard
```

### Usuario existente

```text
Landing
→ Continuar con Facebook
→ Meta devuelve la misma identidad
→ Localizar AuthIdentity existente
→ Actualizar MetaConnection si corresponde
→ Crear sesión interna
→ Dashboard o onboarding pendiente
```

### Resincronización

```text
Pages
→ Resincronizar Pages
→ Validar token actual
→ Consultar todas las páginas de /me/accounts
→ Upsert de Pages
→ Preservar selección previa
→ Nuevas Pages quedan AVAILABLE
→ Pages ausentes quedan ACCESS_LOST, no se borran
→ Mostrar resumen y permitir seleccionar Pages nuevas
```

### Reautorización

```text
Pages
→ Actualizar acceso en Facebook
→ Ejecutar Facebook Login for Business otra vez
→ Validar y reemplazar token
→ Resincronizar
→ Recuperar Pages/permisos disponibles
```

## 3. Principios no negociables

- La identidad interna y la conexión Meta son conceptos separados.
- `providerUserId`/Meta User ID, no el email, identifica el perfil de Facebook.
- Un mismo perfil de Facebook no puede crear accidentalmente varias cuentas internas.
- Todas las Pages descubiertas se guardan, aunque el usuario seleccione solo algunas.
- “Meta autorizó la Page” y “el usuario activó la Page en nuestro producto” son estados distintos.
- Una Page que desaparece de una sincronización no se elimina; se marca como acceso perdido.
- Los tokens nunca se devuelven al frontend después de procesarlos.
- Todos los tokens persistidos se cifran mediante el `TokenVaultService` existente.
- El botón de resincronización usa primero el token vigente; no obliga al usuario a iniciar sesión otra vez si no hace falta.
- La reautorización actualiza la conexión existente; no crea otro `User`.
- Los endpoints de Meta permanecen encapsulados en `MetaGraphClient`.
- No usar email de Facebook como clave única ni como requisito del registro.

## 4. Alcance

### Incluido

- Registro e inicio de sesión con Facebook Login for Business.
- Identidad externa desacoplada mediante `AuthIdentity`.
- Sesión interna de la aplicación.
- Creación automática de un workspace personal.
- Sincronización inicial completa y paginada de Pages.
- Selector de Pages durante onboarding.
- Estados de selección y acceso independientes.
- Resincronización manual.
- Reautorización/reconexión.
- Activar y desactivar Pages posteriormente.
- Manejo de Pages nuevas, removidas y recuperadas.
- Auditoría, errores, seguridad y pruebas.

### Fuera de alcance

- Vincular varios perfiles de Facebook a una misma cuenta interna.
- Fusionar dos cuentas internas.
- Invitaciones de equipo y roles editoriales avanzados.
- Instagram y otras redes.
- Eliminación física inmediata del historial al desconectar.
- Usar System User Access Tokens en el MVP.

## 5. Decisiones de arquitectura

### 5.1 Facebook es proveedor inicial de identidad

El producto tendrá inicialmente un único método visible:

```text
Continuar con Facebook
```

No obstante, la base de datos debe soportar otros proveedores en el futuro mediante `AuthIdentity`.

### 5.2 Tipo de configuración de Meta

Mantener una configuración de Facebook Login for Business de tipo:

```text
User Access Token
```

con activos Facebook Pages y permisos:

```text
pages_show_list
pages_read_engagement
pages_manage_posts
pages_manage_engagement
```

Usar `META_LOGIN_CONFIGURATION_ID`; no reconstruir manualmente scopes diferentes en cada pantalla.

### 5.3 Una conexión activa por usuario en el MVP

El modelo permitirá evolucionar, pero los servicios del MVP asumirán una conexión Meta activa por usuario. La reconexión actualiza esa conexión.

### 5.4 Guardar todas las Pages descubiertas

La tabla `FacebookPage` representa Pages conocidas por la aplicación, no solamente las Pages activadas. Dos estados separados controlan acceso y selección.

## 6. Auditoría obligatoria antes de editar

El agente debe comenzar inspeccionando el repositorio y documentar:

- estructura actual del monorepo;
- `AGENTS.md` aplicables;
- versión instalada de Prisma/NestJS/Next.js;
- modelo actual de `User`, `MetaConnection`, `FacebookPage`, `Workspace` y sesiones;
- flujo actual de login;
- contratos existentes;
- migraciones ya aplicadas;
- cambios locales del usuario;
- pruebas y comandos disponibles.

No sustituir código funcional por una reescritura general. Adaptar este plan a la arquitectura real y conservar compatibilidad donde sea razonable.

Antes de crear la migración, entregar un breve mapa:

```text
Existe ahora                         Cambio propuesto
─────────────────────────────────────────────────────
User                                añadir AuthIdentity relation
MetaConnection                      upsert por usuario/Meta User ID
FacebookPage                        añadir estados y lastSeenAt
Login actual                        unificar signup/login/reconnect
Listado de Pages                    añadir selector + sync
```

## 7. Cambios de Prisma

El siguiente esquema es una especificación de intención. Ajustarlo al schema existente sin duplicar modelos ni romper relaciones válidas.

### 7.1 Proveedor de identidad

```prisma
enum AuthProvider {
  FACEBOOK
  GOOGLE
  EMAIL
}

model AuthIdentity {
  id             String       @id @default(cuid())
  userId         String
  provider       AuthProvider
  providerUserId String
  createdAt      DateTime     @default(now())
  updatedAt      DateTime     @updatedAt

  user User @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@unique([provider, providerUserId])
  @@index([userId])
}
```

Actualizar `User`:

```prisma
model User {
  id                    String         @id @default(cuid())
  email                 String?        @unique
  displayName           String?
  pictureUrl            String?
  onboardingCompletedAt DateTime?
  createdAt             DateTime       @default(now())
  updatedAt             DateTime       @updatedAt

  authIdentities        AuthIdentity[]
  metaConnections       MetaConnection[]
  memberships           WorkspaceMember[]
}
```

No hacer obligatorio `email` para usuarios registrados con Facebook.

### 7.2 Estados de Pages

```prisma
enum PageSelectionStatus {
  AVAILABLE
  SELECTED
  DISABLED
}

enum PageAccessStatus {
  ACTIVE
  ACCESS_LOST
  TOKEN_ERROR
}
```

Actualizar `FacebookPage` con:

```prisma
model FacebookPage {
  id                    String              @id @default(cuid())
  workspaceId           String
  metaConnectionId      String
  facebookPageId        String
  name                  String
  pictureUrl            String?

  selectionStatus       PageSelectionStatus @default(AVAILABLE)
  accessStatus          PageAccessStatus    @default(ACTIVE)
  grantedTasks          String[]

  pageTokenCiphertext   String
  pageTokenIv           String
  pageTokenAuthTag      String
  encryptionKeyVersion Int                  @default(1)
  tokenExpiresAt        DateTime?

  selectedAt            DateTime?
  lastSeenAt            DateTime?
  lastSyncedAt          DateTime?
  accessLostAt          DateTime?
  createdAt             DateTime             @default(now())
  updatedAt             DateTime             @updatedAt

  workspace             Workspace            @relation(fields: [workspaceId], references: [id], onDelete: Cascade)
  metaConnection        MetaConnection       @relation(fields: [metaConnectionId], references: [id], onDelete: Cascade)

  @@unique([metaConnectionId, facebookPageId])
  @@index([workspaceId, selectionStatus, accessStatus])
  @@index([metaConnectionId, lastSeenAt])
}
```

Si el schema existente usa `status`, migrar su semántica cuidadosamente o renombrarlo. No dejar dos campos ambiguos para el mismo concepto.

### 7.3 Ejecuciones de sincronización

Recomendado para soporte y auditoría:

```prisma
enum PageSyncStatus {
  RUNNING
  SUCCEEDED
  FAILED
}

enum PageSyncTrigger {
  ONBOARDING
  MANUAL
  REAUTHORIZE
  SYSTEM
}

model PageSyncRun {
  id               String          @id @default(cuid())
  metaConnectionId String
  trigger          PageSyncTrigger
  status           PageSyncStatus  @default(RUNNING)
  discoveredCount  Int             @default(0)
  addedCount       Int             @default(0)
  updatedCount     Int             @default(0)
  accessLostCount  Int             @default(0)
  errorCode        String?
  errorMessage     String?
  startedAt        DateTime        @default(now())
  completedAt      DateTime?

  metaConnection MetaConnection @relation(fields: [metaConnectionId], references: [id], onDelete: Cascade)

  @@index([metaConnectionId, startedAt])
}
```

Guardar solo mensajes de error sanitizados.

### 7.4 Restricciones

- `AuthIdentity(provider, providerUserId)` es única globalmente.
- `FacebookPage(metaConnectionId, facebookPageId)` es única.
- Una Page puede conocerse por conexiones distintas si en el futuro existen equipos; no asumir unicidad global de `facebookPageId`.
- En el MVP, el servicio impide más de una conexión Meta activa por usuario.

## 8. Estrategia de migración de datos

La actualización debe funcionar tanto en una base vacía como en una base con usuarios existentes.

### Si no hay datos reales

- Crear migración Prisma normal.
- Aplicar seed de desarrollo sin tokens reales.

### Si existen usuarios y conexiones

1. Crear `AuthIdentity` y nuevos campos de Page inicialmente compatibles con datos existentes.
2. Backfill de identidad desde `MetaConnection.metaUserId`:

```text
provider = FACEBOOK
providerUserId = meta_connections.meta_user_id
userId = meta_connections.user_id
```

3. Detectar antes del constraint cualquier `metaUserId` asociado a varios usuarios.
4. Si existen duplicados, detener la migración y generar reporte; no decidir automáticamente qué cuenta conservar.
5. Backfill de Pages:

```text
selectionStatus = SELECTED  si la Page ya estaba habilitada/activa
selectionStatus = AVAILABLE en caso contrario
accessStatus = ACTIVE       si la conexión era utilizable
lastSeenAt = lastSyncedAt o updatedAt
```

6. Añadir constraints únicos después del backfill.
7. Mantener migración reversible cuando sea viable.

No usar `prisma db push` en entornos compartidos. Crear una migración con nombre parecido a:

```text
facebook_auth_identity_page_onboarding_sync
```

## 9. Flujo de autenticación unificado

### 9.1 Intenciones

El backend debe distinguir:

```ts
type MetaAuthIntent = 'SIGNUP_OR_LOGIN' | 'REAUTHORIZE';
```

La intención se asocia al `state` OAuth almacenado temporalmente; nunca confiar en una intención devuelta sin validar por el navegador.

### 9.2 Inicio

```http
POST /v1/auth/meta/start
```

Payload opcional:

```json
{
  "intent": "SIGNUP_OR_LOGIN"
}
```

Respuesta:

```json
{
  "state": "opaque-one-time-state",
  "configurationId": "public-configuration-id",
  "appId": "public-app-id",
  "graphApiVersion": "configured-version"
}
```

El `state` debe ser de un solo uso, aleatorio, tener vencimiento corto y estar ligado a la sesión/navegador que inició el flujo.

### 9.3 Finalización

```http
POST /v1/auth/meta/complete
```

El payload exacto dependerá del flujo vigente generado por Facebook Login for Business. Encapsularlo en un DTO validado. No aceptar arbitrariamente `userId` de Meta enviado por el navegador.

El backend debe:

1. Validar `state` y consumirlo una sola vez.
2. Validar el token/código mediante Meta.
3. Comprobar `is_valid`, `app_id`, expiraciones e identidad.
4. Obtener el perfil mínimo desde `/me`.
5. Verificar los permisos concedidos.
6. Intercambiar por token de larga duración cuando aplique.
7. Buscar `AuthIdentity(FACEBOOK, metaUserId)`.
8. Crear o actualizar la cuenta en una transacción.
9. Cifrar y guardar el token de usuario.
10. Crear una sesión interna mediante cookie segura.
11. Lanzar/ejecutar la sincronización inicial.
12. Devolver `isNewUser` y `nextPath`.

Respuesta sugerida:

```json
{
  "user": {
    "id": "user-id",
    "displayName": "Nombre",
    "pictureUrl": "https://..."
  },
  "isNewUser": true,
  "onboardingCompleted": false,
  "nextPath": "/onboarding/pages"
}
```

### 9.4 Resolución de identidad

Pseudocódigo obligatorio:

```ts
const identity = await prisma.authIdentity.findUnique({
  where: {
    provider_providerUserId: {
      provider: AuthProvider.FACEBOOK,
      providerUserId: metaUser.id,
    },
  },
  include: { user: true },
});

if (identity) {
  await updateExistingMetaConnection(identity.userId, validatedToken);
  return createInternalSession(identity.userId);
}

return prisma.$transaction(async (tx) => {
  const user = await tx.user.create(/* ... */);
  const workspace = await tx.workspace.create(/* ... */);
  await tx.workspaceMember.create(/* OWNER */);
  await tx.authIdentity.create(/* FACEBOOK + metaUserId */);
  await tx.metaConnection.create(/* encrypted token */);
  return user;
});
```

Manejar la carrera de dos callbacks simultáneos apoyándose en el constraint único. Si uno pierde la carrera, volver a leer la identidad existente; no devolver error 500 ni crear un workspace huérfano.

## 10. Sesión interna

Facebook autentica la identidad externa; la aplicación emite su propia sesión.

Requisitos:

- cookie `HttpOnly`;
- `Secure` en entornos HTTPS;
- `SameSite=Lax` o política compatible con el callback elegido;
- rotación de sesión después de autenticación;
- expiración y revocación propias;
- CSRF en mutaciones cuando corresponda;
- logout interno independiente de desconectar Meta.

No almacenar User Access Token en `localStorage`, `sessionStorage`, Zustand persistente ni cookies legibles por JavaScript.

## 11. Servicio de sincronización de Pages

Crear una única operación de dominio reutilizable:

```ts
interface SyncFacebookPagesInput {
  userId: string;
  metaConnectionId: string;
  trigger: 'ONBOARDING' | 'MANUAL' | 'REAUTHORIZE' | 'SYSTEM';
}

interface SyncFacebookPagesResult {
  discovered: number;
  added: number;
  updated: number;
  accessLost: number;
  restored: number;
  pages: Array<SafeFacebookPageDto>;
}
```

### 11.1 Algoritmo

1. Comprobar que la conexión pertenece al usuario autenticado.
2. Adquirir un lock `page-sync:{metaConnectionId}`.
3. Crear `PageSyncRun(RUNNING)`.
4. Descifrar el User Access Token en memoria.
5. Validar token/permisos/expiraciones.
6. Definir `syncStartedAt = now()`.
7. Consultar `/me/accounts` con los campos necesarios.
8. Recorrer todas las páginas de paginación hasta completar la respuesta.
9. Para cada Page:
   - cifrar el Page Access Token;
   - upsert por `metaConnectionId + facebookPageId`;
   - actualizar nombre, foto, tareas y token;
   - establecer `accessStatus = ACTIVE`;
   - establecer `lastSeenAt = syncStartedAt`;
   - preservar `selectionStatus` de registros existentes;
   - usar `AVAILABLE` para Pages nuevas;
   - limpiar `accessLostAt` si la Page reaparece.
10. Solo si la descarga paginada concluyó correctamente, buscar Pages de esa conexión con `lastSeenAt < syncStartedAt` y marcarlas `ACCESS_LOST`.
11. Nunca borrar publicaciones o Page records.
12. Completar `PageSyncRun(SUCCEEDED)` con contadores.
13. Liberar lock en `finally`.

Si una llamada o página de la paginación falla, no marcar Pages como perdidas. Completar el sync como `FAILED`.

### 11.2 Regla de selección

El upsert nunca debe convertir automáticamente:

```text
SELECTED → AVAILABLE
DISABLED → AVAILABLE
```

Una Page nueva empieza como `AVAILABLE`. Una Page recuperada vuelve a `ACTIVE`, pero conserva su selección anterior.

### 11.3 Tareas/capacidades

Centralizar la validación:

```ts
function canPublishToPage(tasks: string[]): boolean;
function canCommentAsPage(tasks: string[]): boolean;
```

No dispersar strings de tareas por controladores y componentes.

## 12. Endpoints

### Autenticación

```text
POST   /v1/auth/meta/start
POST   /v1/auth/meta/complete
POST   /v1/auth/logout
GET    /v1/me
```

### Onboarding

```text
GET    /v1/onboarding/pages
POST   /v1/onboarding/pages/select
POST   /v1/onboarding/complete
```

### Gestión de Pages

```text
GET    /v1/facebook/pages
POST   /v1/facebook/pages/sync
POST   /v1/facebook/reconnect/start
POST   /v1/facebook/reconnect/complete
PATCH  /v1/facebook/pages/:pageId/selection
DELETE /v1/facebook/connection
```

Si el código existente ya usa un callback OAuth en vez de `complete`, conservar consistencia y semántica sin duplicar ambos estilos.

### 12.1 Selección inicial

```http
POST /v1/onboarding/pages/select
```

```json
{
  "pageIds": ["internal-page-id-1", "internal-page-id-2"]
}
```

Validaciones:

- arreglo no vacío si el producto exige al menos una Page;
- sin IDs duplicados;
- todas pertenecen al workspace/conexión del usuario;
- todas tienen `accessStatus = ACTIVE`;
- poseen capacidades mínimas;
- actualización transaccional;
- Pages omitidas permanecen `AVAILABLE`, no se borran.

### 12.2 Activar/desactivar Page

```http
PATCH /v1/facebook/pages/:pageId/selection
```

```json
{
  "selected": true
}
```

Al activar:

```text
selectionStatus = SELECTED
selectedAt = now()
```

Al desactivar:

```text
selectionStatus = DISABLED
```

No permitir activar una Page con `ACCESS_LOST` o `TOKEN_ERROR`.

### 12.3 Resincronización

```http
POST /v1/facebook/pages/sync
```

Respuesta:

```json
{
  "discovered": 7,
  "added": 2,
  "updated": 5,
  "accessLost": 1,
  "restored": 0,
  "newPageIds": ["page-internal-6", "page-internal-7"]
}
```

Si existe otro sync:

```http
409 Conflict
```

```json
{
  "code": "PAGE_SYNC_IN_PROGRESS",
  "message": "Ya hay una resincronización en curso."
}
```

## 13. Reautorización

La resincronización y la reautorización no son lo mismo.

### Resincronización

- usa el token almacenado;
- no abre Meta;
- detecta Pages accesibles para ese token;
- es la primera acción recomendada.

### Reautorización

- vuelve a abrir Facebook Login for Business;
- usa el mismo `META_LOGIN_CONFIGURATION_ID`;
- actualiza el User Access Token;
- vuelve a validar permisos;
- reemplaza el token cifrado de la conexión existente;
- ejecuta sincronización con trigger `REAUTHORIZE`;
- nunca crea otra cuenta para el mismo Meta User ID.

Mostrar reautorización cuando:

- token inválido o revocado;
- expiró acceso a datos;
- faltan permisos requeridos;
- el usuario indica que una Page no aparece;
- Meta devuelve error de autorización al publicar.

Si después de reautorizar una Page sigue sin aparecer, mostrar instrucciones para revisar el acceso de la integración en Facebook/Meta Business y verificar que el perfil tenga tareas suficientes sobre esa Page.

No prometer que una resincronización normal puede descubrir una Page que nunca fue autorizada a la integración.

## 14. Interfaz web

### 14.1 `/login`

Contenido mínimo:

```text
Programa publicaciones para tus Facebook Pages

[ Continuar con Facebook ]

Al continuar aceptas los Términos y la Política de privacidad.
```

Estados:

- inicial;
- abriendo Facebook;
- procesando conexión;
- usuario canceló;
- faltan permisos;
- error temporal;
- cuenta necesita reautorización.

No mostrar formulario de contraseña de Facebook.

### 14.2 `/onboarding/pages`

Mostrar todas las Pages `ACTIVE` descubiertas como tarjetas seleccionables:

```text
[imagen] Mi Tienda                    [✓]
         Lista para publicar

[imagen] Página de Pruebas            [ ]
         Disponible
```

Acciones:

```text
[ Seleccionar todas ]
[ Continuar con N Pages ]
[ Resincronizar ]
[ No veo una Page ]
```

“No veo una Page” debe explicar primero:

1. confirma que administras la Page;
2. pulsa Resincronizar;
3. si sigue sin aparecer, usa Actualizar acceso en Facebook.

### 14.3 `/pages`

Separar visualmente:

```text
Seleccionadas
Disponibles
Requieren atención
```

Cabecera:

```text
Última sincronización: hace 4 minutos
[ Resincronizar Pages ] [ Actualizar acceso en Facebook ]
```

Cada Page debe mostrar:

- foto y nombre;
- estado de selección;
- estado de acceso;
- última vez detectada;
- acción activar/desactivar;
- mensaje de reconexión cuando corresponda.

### 14.4 Composer

El selector de destino solo muestra Pages:

```text
selectionStatus = SELECTED
AND accessStatus = ACTIVE
```

Si una Page seleccionada pierde acceso, no permitir programar contenido nuevo y mostrar una acción de reconexión.

## 15. Contratos frontend/backend

DTO seguro de Page:

```ts
type SafeFacebookPageDto = {
  id: string;
  facebookPageId: string;
  name: string;
  pictureUrl: string | null;
  selectionStatus: 'AVAILABLE' | 'SELECTED' | 'DISABLED';
  accessStatus: 'ACTIVE' | 'ACCESS_LOST' | 'TOKEN_ERROR';
  canPublish: boolean;
  canComment: boolean;
  selectedAt: string | null;
  lastSeenAt: string | null;
  lastSyncedAt: string | null;
};
```

No incluir:

```text
pageTokenCiphertext
pageTokenIv
pageTokenAuthTag
User Access Token
Page Access Token
App Secret
```

## 16. Seguridad

### OAuth/Login

- `state` aleatorio, de un solo uso y con TTL corto.
- Ligar `state` a navegador/sesión e intención.
- Validar `app_id` del token.
- Validar identidad desde Meta, no desde datos enviados por el cliente.
- Comprobar permisos concedidos después de cada login/reautorización.
- Proteger callbacks contra replay.

### Tokens

- Intercambiar tokens solo en backend.
- Cifrar User y Page Access Tokens.
- Nunca registrar tokens ni payloads completos del login.
- Redactar headers y query params sensibles en logs HTTP.
- Actualizar todos los Page Access Tokens devueltos durante un sync exitoso.
- Mantener versión de clave de cifrado.

### Autorización interna

- Resolver siempre `userId` desde la sesión.
- No aceptar `userId`, `workspaceId` o `metaConnectionId` confiando en el navegador.
- Validar ownership de cada Page antes de seleccionar/desactivar.
- Evitar IDOR entre usuarios.

## 17. Estados y errores de dominio

Normalizar al menos:

```text
META_LOGIN_CANCELLED
META_TOKEN_INVALID
META_TOKEN_EXPIRED
META_DATA_ACCESS_EXPIRED
META_PERMISSION_MISSING
META_IDENTITY_MISMATCH
META_PAGE_LIST_FAILED
PAGE_SYNC_IN_PROGRESS
PAGE_ACCESS_LOST
PAGE_NOT_OWNED
PAGE_CANNOT_PUBLISH
PAGE_CANNOT_COMMENT
ONBOARDING_SELECTION_REQUIRED
```

Mensajes de usuario sugeridos:

| Código                    | Mensaje                                                            |
| ------------------------- | ------------------------------------------------------------------ |
| `META_LOGIN_CANCELLED`    | No se completó la conexión con Facebook.                           |
| `META_PERMISSION_MISSING` | Necesitamos los permisos indicados para administrar tus Pages.     |
| `META_TOKEN_INVALID`      | Tu conexión con Facebook debe actualizarse.                        |
| `PAGE_SYNC_IN_PROGRESS`   | Ya estamos resincronizando tus Pages.                              |
| `PAGE_ACCESS_LOST`        | Ya no tenemos acceso a esta Page. Actualiza el acceso en Facebook. |

## 18. Concurrencia e idempotencia

### Callback duplicado

- `AuthIdentity` unique evita usuarios duplicados.
- La transacción no debe dejar workspace o conexión huérfanos.
- Reintentar lectura después de conflicto único.

### Sync duplicado

- Lock por `metaConnectionId`.
- Una sola `PageSyncRun(RUNNING)` por conexión.
- No ejecutar múltiples secuencias `/me/accounts` simultáneas.

### Selección repetida

- Seleccionar una Page ya seleccionada debe ser idempotente.
- Desactivar una Page ya desactivada debe ser idempotente.

### Page ausente

- Solo marcar `ACCESS_LOST` tras una sincronización completamente exitosa y paginada.
- Nunca inferir pérdida de acceso desde un timeout o respuesta parcial.

## 19. Auditoría y observabilidad

Registrar eventos:

```text
AUTH_META_STARTED
AUTH_META_COMPLETED
AUTH_META_FAILED
USER_CREATED_FROM_META
META_CONNECTION_CREATED
META_CONNECTION_REFRESHED
PAGE_SYNC_STARTED
PAGE_SYNC_COMPLETED
PAGE_SYNC_FAILED
PAGE_SELECTED
PAGE_DISABLED
PAGE_ACCESS_LOST
PAGE_ACCESS_RESTORED
META_REAUTHORIZATION_COMPLETED
```

Campos permitidos en logs:

```text
requestId
userId
workspaceId
metaConnectionId
pageInternalId
syncRunId
trigger
counts
errorCode
providerRequestId
durationMs
```

No registrar mensajes, tokens, cookies, URLs firmadas ni secretos.

Métricas:

- registros nuevos con Facebook;
- logins de usuarios existentes;
- tasa de callbacks fallidos;
- sync exitoso/fallido;
- Pages nuevas por sync;
- Pages con acceso perdido;
- conexiones que requieren reautorización;
- duración de sincronización.

## 20. Pruebas unitarias

### Identidad

- perfil nuevo crea un solo User/AuthIdentity/Workspace/MetaConnection;
- perfil existente reutiliza el mismo User;
- email vacío no impide registro;
- cambio de nombre/foto actualiza perfil sin cambiar identidad;
- dos callbacks simultáneos no crean duplicados;
- `app_id` incorrecto rechaza token;
- Meta User ID del token no puede ser sustituido por payload del cliente.

### Sincronización

- Page nueva se crea `AVAILABLE + ACTIVE`;
- Page existente preserva `SELECTED`;
- Page desactivada preserva `DISABLED`;
- Page ausente tras sync completo queda `ACCESS_LOST`;
- respuesta parcial no marca Pages perdidas;
- Page perdida que reaparece vuelve a `ACTIVE` y conserva selección;
- actualización de token sustituye ciphertext anterior;
- paginación procesa todas las páginas;
- lock evita sync duplicado.

### Selección

- no permite IDs de otro usuario;
- no permite Page `ACCESS_LOST`;
- selección es idempotente;
- onboarding completa solo después de selección válida.

## 21. Pruebas de integración

- PostgreSQL real de prueba con constraints.
- Transacción completa de primer registro.
- Upsert de usuario existente.
- Backfill/migración sobre fixture con datos anteriores.
- Redis/lock de sincronización.
- `MetaGraphClient` simulado mediante servidor HTTP de prueba, no mocks internos frágiles.
- Respuesta paginada de `/me/accounts`.
- Errores 401/403/429/5xx.
- Token revocado durante sync.
- Ownership entre dos usuarios/workspaces.
- Confirmación de que ningún DTO expone campos cifrados.

## 22. Pruebas E2E

### E2E automatizadas

1. Usuario A se registra y ve onboarding.
2. Usuario A selecciona 2 de 4 Pages.
3. Composer muestra únicamente esas 2.
4. Usuario A cierra sesión.
5. Usuario A vuelve con el mismo perfil y conserva cuenta/selección.
6. Sync descubre una quinta Page como `AVAILABLE`.
7. Usuario A activa la quinta Page.
8. Una Page desaparece y queda `ACCESS_LOST` sin perder historial.
9. Reautorización recupera la Page.
10. Usuario B no puede consultar ni seleccionar Pages de A.

### Verificación manual con Meta real

```text
MANUAL_VERIFICATION_REQUIRED
```

Probar con una cuenta y Page controladas:

- registro con Facebook Login for Business;
- consentimiento de los cuatro permisos;
- carga de Pages;
- selección inicial;
- logout/login conservando cuenta;
- asignar una nueva Page al perfil;
- resincronizar y verificar detección;
- retirar acceso a una Page y verificar estado;
- actualizar acceso en Facebook;
- confirmar que Page Access Tokens nunca aparecen en DevTools/respuestas.

No marcar la actualización como terminada si esta prueba real sigue pendiente.

## 23. Cambios de documentación

Actualizar:

- `.env.example`;
- README de desarrollo;
- `docs/meta-integration.md`;
- diagrama de autenticación;
- runbook de tokens revocados;
- instrucciones de App Review;
- política de eliminación de datos si cambia el tratamiento.

Variables mínimas:

```text
META_APP_ID=
META_APP_SECRET=
META_LOGIN_CONFIGURATION_ID=
META_GRAPH_API_VERSION=
META_REDIRECT_URI=
TOKEN_ENCRYPTION_KEY_V1=
TOKEN_ENCRYPTION_ACTIVE_VERSION=1
SESSION_SECRET=
```

La versión de Graph API debe provenir siempre de configuración central.

## 24. Fases de implementación

### Fase 0 — Auditoría

- Inspeccionar proyecto y `AGENTS.md`.
- Identificar auth/modelos existentes.
- Ejecutar pruebas base.
- Documentar discrepancias con este plan.

Criterio de aceptación:

- Existe una estrategia concreta de modificación sin perder cambios actuales.

### Fase 1 — Schema y migración

- Añadir `AuthIdentity`.
- Añadir estados y timestamps de Pages.
- Añadir `PageSyncRun` si no existe equivalente.
- Preparar backfill.
- Crear y probar migración.

Criterio de aceptación:

- Migración funciona en DB vacía y fixture con datos existentes.

### Fase 2 — Auth unificado

- Implementar start/complete.
- Validación de token/código y `state`.
- Resolver identidad por Meta User ID.
- Crear cuenta/workspace o iniciar sesión existente.
- Emitir sesión interna.

Criterio de aceptación:

- Primer login crea una sola cuenta; logins posteriores reutilizan la misma.

### Fase 3 — Sincronización de Pages

- Implementar servicio paginado.
- Upsert, cifrado y preservación de selección.
- Marcar acceso perdido solo después de éxito completo.
- Lock y auditoría.

Criterio de aceptación:

- Nuevas Pages se detectan sin duplicados y los fallos parciales no dañan estado.

### Fase 4 — Onboarding

- Pantalla de selección.
- Endpoints de listar/seleccionar/completar.
- Redirect correcto después del login.
- Composer limitado a seleccionadas activas.

Criterio de aceptación:

- Usuario nuevo elige algunas Pages y llega al dashboard con esa selección.

### Fase 5 — Gestión y resincronización

- Página `/pages` con categorías.
- Resincronizar.
- Activar/desactivar.
- Resumen de Pages nuevas/perdidas.

Criterio de aceptación:

- Usuario puede descubrir y agregar Pages posteriormente sin crear otra cuenta.

### Fase 6 — Reautorización

- Intent `REAUTHORIZE`.
- Actualización de conexión existente.
- Sync posterior.
- UX para tokens/permisos inválidos.

Criterio de aceptación:

- Reautorizar mantiene User, Workspace, Pages, posts y selecciones.

### Fase 7 — Hardening y pruebas

- Seguridad, concurrencia y auditoría.
- Unit/integration/E2E.
- Prueba manual con Meta.
- Documentación/App Review.

Criterio de aceptación:

- Suite verde y verificación manual documentada.

## 25. Definition of Done

- [ ] Existe un único botón principal “Continuar con Facebook”.
- [ ] El usuario nunca entrega su contraseña de Facebook a la aplicación.
- [ ] Primer login crea User, AuthIdentity, Workspace y MetaConnection.
- [ ] Login posterior con el mismo perfil reutiliza exactamente el mismo User.
- [ ] Email no es requisito.
- [ ] Todas las Pages descubiertas quedan persistidas.
- [ ] El usuario selecciona algunas Pages durante onboarding.
- [ ] Las Pages no seleccionadas permanecen disponibles.
- [ ] Composer muestra solo Pages seleccionadas y activas.
- [ ] Resincronización descubre Pages nuevas.
- [ ] Page nueva empieza como `AVAILABLE`.
- [ ] Page ausente se marca `ACCESS_LOST`, no se elimina.
- [ ] Page recuperada conserva selección anterior.
- [ ] Reautorización no crea otra cuenta.
- [ ] Dos usuarios no pueden acceder a recursos del otro.
- [ ] Tokens permanecen cifrados y fuera del frontend/logs.
- [ ] Sync es paginado, idempotente y protegido por lock.
- [ ] Migración preserva usuarios, Pages, posts e historial existentes.
- [ ] Unit, integration, E2E, lint, typecheck y build pasan.
- [ ] Flujo real con Meta está verificado o marcado como bloqueo manual.

## 26. Instrucciones de ejecución para Codex

1. Leer este archivo y el plan principal completo.
2. Inspeccionar el repositorio antes de proponer nombres de archivos concretos.
3. Respetar `AGENTS.md`, arquitectura, estilo y cambios locales existentes.
4. Implementar por fases y mantener el proyecto compilable después de cada fase.
5. No eliminar tablas/campos actuales hasta completar backfill y verificar consumidores.
6. No introducir passwords de Facebook ni autenticación propia innecesaria.
7. No usar el email como identidad de Meta.
8. No devolver tokens en DTOs o logs.
9. No borrar Pages ausentes ni su historial.
10. No marcar Pages como perdidas después de respuestas parciales.
11. No completar onboarding usando IDs no validados.
12. No duplicar servicios Meta; extender `MetaGraphClient` existente.
13. No usar `prisma db push` para el cambio compartido.
14. Después de cada fase ejecutar format, lint, typecheck, pruebas y build relevantes.
15. Entregar por fase: archivos modificados, migraciones, comandos, resultados, riesgos y verificación manual pendiente.
16. Detenerse y pedir decisión si encuentra Meta User IDs duplicados entre usuarios reales o si la migración puede perder datos.

## 27. Entrega esperada del agente

El agente debe terminar con un reporte como:

```text
Implementado
- AuthIdentity y migración
- Login/registro unificado
- Sync paginado de Pages
- Onboarding y selección
- Gestión, resincronización y reautorización

Validación
- pnpm lint: PASS
- pnpm typecheck: PASS
- pnpm test: PASS
- pnpm build: PASS
- E2E: PASS/PENDING
- Meta real: PASS/MANUAL_VERIFICATION_REQUIRED

Pendientes externos
- Advanced Access/App Review
- Credenciales de staging/producción
```

El objetivo no es solo añadir pantallas: la actualización debe garantizar identidad única, persistencia segura, sincronización idempotente y recuperación controlada de permisos sin duplicar cuentas ni perder historial.

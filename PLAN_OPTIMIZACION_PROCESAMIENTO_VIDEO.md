# Plan de implementaciÃ³n â€” AceleraciÃ³n del procesamiento de vÃ­deo

**Proyecto:** `francisco-gomera/Proyecto-Fanpage`  
**Objetivo:** reducir drÃ¡sticamente el tiempo entre `MEDIA_PROCESS` y `MediaAsset = VALIDATED` sin sacrificar compatibilidad, recuperaciÃ³n, idempotencia ni seguridad del pipeline.  
**Estado base revisado:** el Worker actualmente valida con `ffprobe`, genera `thumb.webp` y despuÃ©s **transcodifica todos los vÃ­deos** con `libx264`, `-preset fast`, `-crf 23` y `FFMPEG_THREADS`, aunque el input ya sea H.264/AAC compatible.

---

## 1. Problema actual

El pipeline actual hace, para todo vÃ­deo:

```text
RAW en R2
  â†“
download
  â†“
ffprobe
  â†“
thumb.webp
  â†“
FFmpeg FULL TRANSCODE
  â†“
H.264 + AAC + MP4 + faststart
  â†“
upload processed/video.mp4
  â†“
VALIDATED
```

El cuello de botella principal estÃ¡ en:

```text
Transcoding and optimizing video for production
```

Actualmente `apps/worker/src/video-optimizer.ts` fuerza:

```text
-c:v libx264
-preset fast
-crf 23
-threads <FFMPEG_THREADS>
-c:a aac
-b:a 128k
-movflags +faststart
```

Esto significa que incluso un MP4 H.264/AAC perfectamente usable se decodifica y recodifica por completo.

### Consecuencia

Un vÃ­deo que podrÃ­a prepararse en segundos mediante remux/stream copy puede tardar varios minutos.

---

# 2. Objetivo arquitectÃ³nico

Cambiar de:

```text
TODO VÃDEO
  â†“
FULL_TRANSCODE
```

a:

```text
ffprobe
  â†“
clasificar input
  â”‚
  â”œâ”€â”€ compatible completo
  â”‚      â†“
  â”‚    REMUX
  â”‚    video copy
  â”‚    audio copy
  â”‚
  â”œâ”€â”€ vÃ­deo compatible / audio no compatible
  â”‚      â†“
  â”‚    COPY_VIDEO_TRANSCODE_AUDIO
  â”‚
  â””â”€â”€ incompatible
         â†“
       FULL_TRANSCODE
```

Las tres rutas deben producir finalmente:

```text
processed/video.mp4
```

El resto del sistema no debe saber quÃ© estrategia se utilizÃ³.

---

# 3. Principios que NO se deben romper

Codex debe preservar estas garantÃ­as:

1. `MediaAsset` solo pasa a `VALIDATED` despuÃ©s de que el objeto procesado estÃ© subido correctamente.
2. `processingGeneration` sigue protegiendo jobs viejos.
3. `processingLeaseId` y `processingLeaseUntil` siguen siendo obligatorios para el CAS final.
4. Un intento stale nunca debe modificar una generaciÃ³n nueva.
5. `releasePostsForValidatedMedia()` se llama Ãºnicamente cuando el CAS final ganÃ³.
6. RAW permanece intacto durante procesamiento.
7. El objeto final sigue viviendo en:

```text
workspaces/<workspaceId>/media/<mediaId>/processed/video.mp4
```

8. Thumbnail sigue en:

```text
.../processed/thumb.webp
```

9. `MEDIA_WORKER_CONCURRENCY` no debe incrementarse automÃ¡ticamente.
10. No introducir publicaciÃ³n directa del RAW a Facebook en esta fase.
11. No tocar la semÃ¡ntica de Outbox/BullMQ.
12. No crear migraciones de DB para esta optimizaciÃ³n.

---

# 4. Archivos principales a modificar

Prioridad:

```text
apps/worker/src/video-optimizer.ts
apps/worker/src/media-processor.ts
apps/worker/src/*.test.ts
.env.example
docker-compose.prod.yml   (solo defaults/config documentada si aplica)
README/docs               (si existe secciÃ³n de Worker/media)
```

No deberÃ­an requerirse cambios en:

```text
apps/api
packages/database/schema.prisma
Outbox contracts
BullMQ job schema
```

salvo que los tests/typing existentes lo requieran.

---

# 5. Fase 1 â€” Ampliar metadata de ffprobe

Actualmente `VideoMetadata` contiene aproximadamente:

```ts
type VideoMetadata = {
  valid: boolean;
  durationSec: number;
  width?: number;
  height?: number;
  videoCodec?: string;
  audioCodec?: string;
  error?: string;
};
```

Extenderlo a:

```ts
export type VideoMetadata = {
  valid: boolean;
  durationSec: number;

  width?: number;
  height?: number;

  videoCodec?: string;
  audioCodec?: string;

  pixelFormat?: string;
  videoProfile?: string;
  videoLevel?: number;

  fps?: number;

  formatName?: string;

  hasAudio: boolean;
  audioSampleRate?: number;
  audioChannels?: number;

  rotation?: number;

  error?: string;
};
```

## Extraer con ffprobe

Seguir usando:

```text
-show_format
-show_streams
```

Extraer:

```ts
videoStream.codec_name;
videoStream.pix_fmt;
videoStream.profile;
videoStream.level;
videoStream.width;
videoStream.height;

audioStream?.codec_name;
audioStream?.sample_rate;
audioStream?.channels;

data.format?.format_name;
data.format?.duration;
```

### FPS

Preferir:

```text
avg_frame_rate
```

y usar `r_frame_rate` como fallback.

Crear helper seguro:

```ts
function parseFps(value?: string): number | undefined;
```

Debe manejar:

```text
"30/1"
"30000/1001"
"0/0"
undefined
```

No lanzar excepciÃ³n.

### RotaciÃ³n

Leer cuando estÃ© disponible desde:

```text
videoStream.tags.rotate
```

o side data relevante si ya viene expuesta por ffprobe.

No bloquear el fast path Ãºnicamente por una rotaciÃ³n vÃ¡lida; stream-copy conserva metadata. Si la implementaciÃ³n no puede garantizarlo, ser conservador y mandar esos casos a full transcode.

---

# 6. Fase 2 â€” Crear estrategia explÃ­cita de procesamiento

En `video-optimizer.ts` aÃ±adir:

```ts
export type VideoProcessingStrategy = 'REMUX' | 'COPY_VIDEO_TRANSCODE_AUDIO' | 'FULL_TRANSCODE';
```

Crear una funciÃ³n pura:

```ts
export function selectVideoProcessingStrategy(meta: VideoMetadata): VideoProcessingStrategy;
```

Esta funciÃ³n NO ejecuta FFmpeg.

Debe ser completamente unit-testable.

---

# 7. Criterios iniciales del fast path

Empezar conservador.

## REMUX

Elegir `REMUX` Ãºnicamente cuando:

```text
videoCodec = h264
width <= 1920
pixelFormat = yuv420p
fps <= 60 (si se pudo determinar)
audio = AAC o no hay audio
input vÃ¡lido
```

Formato/contenedor:

- aceptar MP4/MOV compatibles solo cuando ffprobe indique un formato razonablemente muxable a MP4;
- no confiar en la extensiÃ³n del archivo;
- usar `formatName`.

La funciÃ³n debe devolver `FULL_TRANSCODE` ante metadata desconocida en campos crÃ­ticos.

### Regla

Cuando haya duda:

```text
FULL_TRANSCODE
```

Nunca optimizar agresivamente a costa de compatibilidad.

---

# 8. COPY_VIDEO_TRANSCODE_AUDIO

Elegir esta ruta cuando:

```text
videoCodec = h264
width <= 1920
pixelFormat = yuv420p
fps razonable
PERO
audio existe y no es AAC
```

Ejemplos:

```text
H.264 + MP3
H.264 + Opus
H.264 + Vorbis
```

El vÃ­deo no debe recodificarse.

Solo el audio.

---

# 9. FULL_TRANSCODE

Usar si ocurre cualquiera de estas condiciones:

```text
HEVC / h265
AV1
VP8 / VP9
MPEG-4 Visual
codec desconocido
width > 1920
pixel format incompatible/desconocido
metadata crÃ­tica desconocida
fast path previamente fallÃ³
```

Mantener esta ruta como fallback universal.

---

# 10. Fase 3 â€” Implementar REMUX

Crear:

```ts
export async function remuxVideo(inputPath: string, outputPath: string): Promise<void>;
```

Comando equivalente:

```bash
ffmpeg \
  -y \
  -loglevel error \
  -nostats \
  -i input.mp4 \
  -map 0:v:0 \
  -map 0:a:0? \
  -map_metadata -1 \
  -c copy \
  -movflags +faststart \
  output.mp4
```

### Requisitos

- seleccionar solo el primer stream de vÃ­deo;
- primer stream de audio opcional;
- no copiar attachments/subtitles/data streams;
- generar MP4 nuevo;
- aplicar `+faststart`;
- no ejecutar `libx264`;
- no ejecutar AAC encoder;
- mantener timeout usando `runProcess()`.

### Resultado esperado

Para vÃ­deos compatibles el tiempo debe estar dominado por:

```text
download R2
+
copiar archivo
+
upload R2
```

no por CPU.

---

# 11. Fase 4 â€” COPY_VIDEO_TRANSCODE_AUDIO

Crear:

```ts
export async function remuxVideoWithAudioTranscode(
  inputPath: string,
  outputPath: string,
): Promise<void>;
```

Comando conceptual:

```bash
ffmpeg \
  -y \
  -loglevel error \
  -nostats \
  -i input.mp4 \
  -map 0:v:0 \
  -map 0:a:0? \
  -map_metadata -1 \
  -c:v copy \
  -c:a aac \
  -b:a 128k \
  -movflags +faststart \
  output.mp4
```

Si no hay audio esta estrategia no debe seleccionarse.

---

# 12. Fase 5 â€” Optimizar FULL_TRANSCODE

Actualmente se usa:

```text
-preset fast
```

Cambiar a configuraciÃ³n por entorno:

```ts
const preset = process.env.FFMPEG_PRESET ?? 'veryfast';

const crf = process.env.FFMPEG_CRF ?? '23';
```

Comando conceptual:

```bash
ffmpeg \
  -y \
  -loglevel error \
  -nostats \
  -i input.mp4 \
  <filtro de escala solo si hace falta> \
  -c:v libx264 \
  -preset veryfast \
  -crf 23 \
  -threads <FFMPEG_THREADS> \
  -pix_fmt yuv420p \
  -c:a aac \
  -b:a 128k \
  -movflags +faststart \
  output.mp4
```

## Escala condicional

NO aplicar filtro de escala cuando:

```text
width <= 1920
```

Aplicarlo solo cuando:

```text
width > 1920
```

Ejemplo:

```ts
if ((meta.width ?? 0) > 1920) {
  args.push('-vf', "scale='min(1920,iw)':-2");
}
```

AÃ±adir siempre:

```text
-pix_fmt yuv420p
```

para salida conocida.

---

# 13. Fase 6 â€” Crear API Ãºnica de procesamiento

En vez de que `MediaProcessor` conozca detalles FFmpeg, crear algo parecido a:

```ts
export type ProcessVideoResult = {
  strategy: VideoProcessingStrategy;
  metadata: VideoMetadata;
  fallbackUsed: boolean;
};

export async function processVideoForPublication(
  inputPath: string,
  outputPath: string,
  inputMeta: VideoMetadata,
): Promise<ProcessVideoResult>;
```

Flujo:

```ts
const strategy = selectVideoProcessingStrategy(inputMeta);

switch (strategy) {
  case 'REMUX':
  // ...
  case 'COPY_VIDEO_TRANSCODE_AUDIO':
  // ...
  case 'FULL_TRANSCODE':
  // ...
}
```

`MediaProcessor` debe limitarse a:

```text
download
probe
thumbnail
processVideoForPublication
validate output
upload
DB CAS
```

---

# 14. Fase 7 â€” Fallback seguro

El fast path debe ser una optimizaciÃ³n, no una nueva fuente de fallos.

Si:

```text
REMUX
```

falla, hacer:

```text
log warning
eliminar output parcial
FULL_TRANSCODE
```

Igualmente:

```text
COPY_VIDEO_TRANSCODE_AUDIO
```

si falla:

```text
â†’ eliminar output parcial
â†’ FULL_TRANSCODE
```

Pseudo:

```ts
try {
  await runFastStrategy(...);
} catch (error) {
  log.warn(
    'media_fast_path_failed_falling_back',
    {
      mediaAssetId,
      requestedStrategy,
      error: safeError,
    },
  );

  await fs.promises.rm(outputPath, {
    force: true,
  });

  await transcodeVideo(...);
  fallbackUsed = true;
}
```

### Importante

No llamar a `handleProcessingFailure()` hasta que:

```text
fast path
+
fallback full transcode
```

hayan fallado.

---

# 15. Fase 8 â€” Validar el output

DespuÃ©s de generar `output.mp4`, antes de subirlo a R2:

```ts
const outputMeta = await validateAndExtractMetadata(outputPath);
```

Exigir:

```text
outputMeta.valid = true
outputMeta.durationSec > 0
outputMeta.videoCodec = h264
```

Si hay audio:

```text
audioCodec = aac
```

para outputs FULL_TRANSCODE/AUDIO_TRANSCODE.

Para `REMUX`, como ya fue seleccionado conservadoramente, validar que la metadata sigue cumpliendo el fast path.

### VerificaciÃ³n de duraciÃ³n

Evitar falsos positivos.

Comprobar que:

```text
abs(outputDuration - inputDuration)
```

estÃ© dentro de una tolerancia razonable.

Por ejemplo:

```text
max(1 segundo, 2 %)
```

No hacer comparaciÃ³n byte-a-byte.

---

# 16. Fase 9 â€” Thumbnail

Mantener la generaciÃ³n de:

```text
thumb.webp
```

pero no convertirla en blocker de la selecciÃ³n de estrategia.

No intentar optimizarla primero; el mayor ahorro viene de evitar `libx264`.

### No paralelizar todavÃ­a

En instancias pequeÃ±as:

```text
thumbnail FFmpeg
+
transcode FFmpeg
```

en paralelo pueden competir por CPU.

Mantener secuencial en esta fase:

```text
probe
â†’ thumbnail
â†’ remux/transcode
```

MÃ¡s adelante se puede benchmarkear paralelizaciÃ³n.

---

# 17. Fase 10 â€” InstrumentaciÃ³n de tiempos

AÃ±adir mÃ©tricas/logs por etapa.

En `MediaProcessor.processVideo()`:

```ts
const startedAt = performance.now();
```

Capturar:

```text
downloadMs
probeMs
thumbnailMs
encodeMs
uploadMs
totalMs
```

Usar `performance.now()` o un helper monotÃ³nico.

Ejemplo de log:

```json
{
  "message": "media_video_processing_completed",
  "mediaAssetId": "...",
  "strategy": "REMUX",
  "fallbackUsed": false,
  "downloadMs": 3800,
  "probeMs": 180,
  "thumbnailMs": 1200,
  "encodeMs": 2900,
  "uploadMs": 2400,
  "totalMs": 10480,
  "inputBytes": 14000000,
  "outputBytes": 13900000,
  "width": 1080,
  "height": 1920,
  "videoCodec": "h264",
  "audioCodec": "aac"
}
```

No incluir:

```text
tokens
signed URLs
credentials
R2 secrets
```

---

# 18. Log explÃ­cito de estrategia

Antes de procesar:

```text
media_video_processing_strategy_selected
```

Metadata segura:

```ts
{
  mediaAssetId,
  strategy,
  videoCodec,
  audioCodec,
  pixelFormat,
  width,
  height,
  fps,
}
```

AsÃ­ producciÃ³n permitirÃ¡ saber inmediatamente:

```text
REMUX
vs
FULL_TRANSCODE
```

---

# 19. Variables de entorno

AÃ±adir a configuraciÃ³n/documentaciÃ³n:

```env
VIDEO_SMART_PROCESSING_ENABLED=true

FFMPEG_PRESET=veryfast
FFMPEG_CRF=23

FFMPEG_THREADS=1
```

`FFMPEG_THREADS` ya existe; mantener compatibilidad.

## RecomendaciÃ³n Northflank

No asumir CPU disponible.

Inicial:

```env
MEDIA_WORKER_CONCURRENCY=1
FFMPEG_THREADS=1
FFMPEG_PRESET=veryfast
FFMPEG_CRF=23
VIDEO_SMART_PROCESSING_ENABLED=true
```

Si la instancia tiene al menos 2 vCPU sostenidas y hay headroom:

```env
FFMPEG_THREADS=2
```

No aumentar `MEDIA_WORKER_CONCURRENCY` al mismo tiempo que threads.

Cambiar una sola variable por benchmark.

---

# 20. Feature flag

Implementar:

```env
VIDEO_SMART_PROCESSING_ENABLED=true
```

Si:

```text
false
```

forzar:

```text
FULL_TRANSCODE
```

manteniendo el nuevo preset/config.

Esto da rollback operacional sin redeploy de cÃ³digo.

---

# 21. Compatibilidad hacia atrÃ¡s

No cambiar:

```text
ProcessMediaJob
MEDIA_PROCESS
processingGeneration
processedStorageKey
thumbnailStorageKey
```

No cambiar esquema Prisma.

No cambiar payload de Outbox.

No cambiar URL final esperada por Publisher.

---

# 22. Tests unitarios â€” strategy selector

Crear:

```text
apps/worker/src/video-optimizer.test.ts
```

o ampliar tests existentes.

Casos mÃ­nimos:

### Caso 1

```text
h264
aac
yuv420p
1920x1080
30 fps
```

Esperado:

```text
REMUX
```

### Caso 2

```text
h264
sin audio
yuv420p
1280x720
```

Esperado:

```text
REMUX
```

### Caso 3

```text
h264
opus
yuv420p
1920x1080
30 fps
```

Esperado:

```text
COPY_VIDEO_TRANSCODE_AUDIO
```

### Caso 4

```text
hevc
aac
```

Esperado:

```text
FULL_TRANSCODE
```

### Caso 5

```text
h264
aac
3840x2160
```

Esperado:

```text
FULL_TRANSCODE
```

### Caso 6

```text
h264
aac
yuv444p
```

Esperado:

```text
FULL_TRANSCODE
```

### Caso 7

```text
h264
aac
pixelFormat undefined
```

Esperado:

```text
FULL_TRANSCODE
```

### Caso 8

```text
codec undefined
```

Esperado:

```text
FULL_TRANSCODE
```

### Caso 9

Feature flag disabled:

```text
VIDEO_SMART_PROCESSING_ENABLED=false
```

Esperado:

```text
FULL_TRANSCODE
```

---

# 23. Tests de parseo ffprobe

AÃ±adir fixtures JSON pequeÃ±os.

Probar:

```text
avg_frame_rate = 30000/1001
â†’ ~29.97

avg_frame_rate = 0/0
â†’ undefined

audio inexistente
â†’ hasAudio=false

AAC
â†’ audioCodec=aac

rotation presente
â†’ rotation parseada
```

No ejecutar FFmpeg real para estos tests.

---

# 24. Tests de argumentos FFmpeg

Separar construcciÃ³n de args para poder testear sin ejecutar binarios.

Por ejemplo:

```ts
export function buildRemuxArgs(...)
export function buildAudioTranscodeArgs(...)
export function buildFullTranscodeArgs(...)
```

Validar que REMUX contiene:

```text
-c copy
-movflags +faststart
```

y NO contiene:

```text
libx264
aac encoder
-vf scale
```

Validar audio-transcode:

```text
-c:v copy
-c:a aac
```

Validar FULL:

```text
-c:v libx264
-preset <env>
-crf <env>
-pix_fmt yuv420p
```

---

# 25. Test de fallback

Mockear:

```text
REMUX
```

para que `runProcess()` falle.

Esperado:

```text
REMUX falla
â†’ output parcial se elimina
â†’ FULL_TRANSCODE ejecuta
â†’ resultado success
â†’ fallbackUsed=true
```

No debe terminar:

```text
MediaAsset FAILED
```

si el fallback funciona.

---

# 26. Test MediaProcessor

Mockear optimizer.

Entrada:

```text
VideoMetadata compatible
```

Esperar:

```text
strategy REMUX
upload processed/video.mp4
CAS VALIDATED
releasePostsForValidatedMedia()
```

Verificar que:

```text
rawStorageKey
```

no cambia.

---

# 27. Test stale generation

Mantener/crear test:

```text
jobGeneration = 1
DB processingGeneration = 2
```

Esperado:

```text
ningÃºn FFmpeg
ningÃºn upload
ningÃºn update
```

La optimizaciÃ³n no debe degradar la garantÃ­a de generaciones.

---

# 28. Benchmarks manuales obligatorios

Antes de activar producciÃ³n, usar al menos 3 vÃ­deos.

## Fixture A â€” fast path

```text
1080p
H.264
AAC
30fps
10â€“30 MB
```

Esperado:

```text
strategy = REMUX
```

Comparar contra pipeline antiguo.

Objetivo:

```text
>= 5x mÃ¡s rÃ¡pido
```

en etapa de procesamiento local para ese mismo input.

---

## Fixture B â€” audio-only conversion

```text
1080p
H.264
audio no AAC
```

Esperado:

```text
COPY_VIDEO_TRANSCODE_AUDIO
```

Debe evitar `libx264`.

---

## Fixture C â€” full transcode

```text
HEVC o 4K
```

Esperado:

```text
FULL_TRANSCODE
```

Comparar:

```text
preset fast
vs
preset veryfast
```

Objetivo orientativo:

```text
mejora >= 1.3x
```

sin exigir valor absoluto por variaciones de CPU.

---

# 29. QuÃ© medir

Para cada archivo registrar:

```text
input size
duration
codec
resolution
strategy
download ms
thumbnail ms
encode/remux ms
upload ms
total ms
output size
```

El objetivo no es solo bajar el tiempo de FFmpeg.

El objetivo final es:

```text
MEDIA_PROCESS recibido
â†“
VALIDATED
```

---

# 30. No aumentar concurrencia al principio

Mantener:

```env
MEDIA_WORKER_CONCURRENCY=1
```

Motivo:

```text
1 vÃ­deo FULL_TRANSCODE
```

puede consumir toda la CPU del sandbox.

Dos jobs concurrentes podrÃ­an hacer que:

```text
cada uno tarde el doble
+
BullMQ locks/stalls
```

Primero reducir trabajo por vÃ­deo.

DespuÃ©s benchmarkear concurrencia.

---

# 31. BullMQ lock duration

Actualmente el Worker tiene:

```text
MEDIA_JOB_LOCK_DURATION_MS
```

No reducirlo con esta implementaciÃ³n.

Como los full transcodes pueden seguir tardando, mantener margen suficiente.

El lease de DB y heartbeat siguen siendo la principal protecciÃ³n.

---

# 32. Timeout

Mantener:

```env
FFMPEG_TIMEOUT_MS=900000
```

inicialmente.

No reducir timeout solo porque el fast path es rÃ¡pido.

Los vÃ­deos incompatibles seguirÃ¡n necesitando full transcode.

MÃ¡s adelante puede haber timeouts especÃ­ficos:

```text
REMUX timeout mÃ¡s corto
FULL timeout largo
```

pero no es necesario en la primera implementaciÃ³n.

---

# 33. Output size

No asumir que `REMUX` reduce tamaÃ±o.

Su objetivo es:

```text
compatibilidad + velocidad
```

No compresiÃ³n.

`FULL_TRANSCODE` puede reducir o aumentar tamaÃ±o segÃºn input.

Seguir actualizando `MediaAsset.sizeBytes` con:

```text
stats.size
```

del output real.

---

# 34. Errores de fast path

Usar cÃ³digos/logs diferenciados:

```text
MEDIA_REMUX_FAILED
MEDIA_AUDIO_TRANSCODE_FAILED
MEDIA_FULL_TRANSCODE_FAILED
```

Pero al usuario final mantener mensaje genÃ©rico:

```text
No fue posible preparar el archivo multimedia para publicar.
```

No filtrar stderr tÃ©cnico al frontend.

---

# 35. Observabilidad de fallback

Si el selector eligiÃ³ REMUX pero fallÃ³:

```text
media_fast_path_failed_falling_back
```

debe incluir:

```text
strategy
videoCodec
audioCodec
formatName
safe error code
```

Esto permitirÃ¡ endurecer el selector con datos reales.

---

# 36. Rollout

## Etapa 1 â€” merge con flag apagado

Desplegar:

```env
VIDEO_SMART_PROCESSING_ENABLED=false
FFMPEG_PRESET=veryfast
```

Confirmar que el pipeline existente sigue funcionando.

---

## Etapa 2 â€” activar smart processing

En Northflank:

```env
VIDEO_SMART_PROCESSING_ENABLED=true
```

Sin cambiar concurrency.

---

## Etapa 3 â€” observar 20â€“50 vÃ­deos

Contar:

```text
REMUX
COPY_VIDEO_TRANSCODE_AUDIO
FULL_TRANSCODE
fallback
failures
```

---

## Etapa 4 â€” ajustar threads

Solo si CPU disponible.

Probar:

```env
FFMPEG_THREADS=2
```

con `MEDIA_WORKER_CONCURRENCY=1`.

Comparar mÃ©tricas.

---

# 37. Rollback

Debe ser posible volver a comportamiento conservador sin revertir commit:

```env
VIDEO_SMART_PROCESSING_ENABLED=false
FFMPEG_PRESET=fast
FFMPEG_THREADS=1
```

Deploy/restart Worker.

No requiere migraciÃ³n.

---

# 38. Criterios de aceptaciÃ³n

No considerar terminado hasta cumplir:

```text
[ ] ffprobe extrae metadata ampliada sin romper inputs actuales

[ ] existe selectVideoProcessingStrategy() pura

[ ] H.264 + AAC + yuv420p + <=1080p usa REMUX

[ ] H.264 + audio no AAC copia vÃ­deo y recodifica solo audio

[ ] HEVC/AV1/4K/incompatible usa FULL_TRANSCODE

[ ] REMUX no contiene libx264

[ ] REMUX no recodifica audio

[ ] fast path fallido cae automÃ¡ticamente a FULL_TRANSCODE

[ ] output se vuelve a validar antes de subir a R2

[ ] thumbnail sigue generÃ¡ndose

[ ] processed/video.mp4 sigue siendo la ruta final

[ ] MediaAsset solo pasa VALIDATED despuÃ©s de upload exitoso

[ ] releasePostsForValidatedMedia sigue protegido por CAS

[ ] stale generation no puede escribir resultado

[ ] logs indican strategy

[ ] logs incluyen tiempos por etapa

[ ] VIDEO_SMART_PROCESSING_ENABLED permite rollback

[ ] FFMPEG_PRESET configurable

[ ] FFMPEG_CRF configurable

[ ] tests unitarios cubren selector

[ ] tests cubren args de cada estrategia

[ ] test cubre fallback

[ ] CI pasa

[ ] Docker Worker sigue compilando

[ ] Fixture H.264/AAC compatible muestra mejora grande

[ ] No aparecen nuevos BullMQ stalled jobs en ejecuciÃ³n estable
```

---

# 39. DefiniciÃ³n de terminado

El resultado final debe comportarse asÃ­:

```text
Usuario sube vÃ­deo
       â†“
R2 RAW
       â†“
MEDIA_PROCESS
       â†“
ffprobe
       â†“
â”Œâ”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”
â”‚ Â¿ya es H.264/AAC/yuv420p compatible? â”‚
â””â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”˜
       â”‚
       â”œâ”€â”€ sÃ­
       â”‚    â†“
       â”‚  REMUX
       â”‚    â†“
       â”‚  segundos
       â”‚
       â”œâ”€â”€ vÃ­deo sÃ­ / audio no
       â”‚    â†“
       â”‚  COPY VIDEO
       â”‚  TRANSCODE AUDIO
       â”‚    â†“
       â”‚  rÃ¡pido
       â”‚
       â””â”€â”€ no
            â†“
          libx264
          veryfast
            â†“
          full transcode

       â†“
validar output
       â†“
R2 processed/video.mp4
       â†“
VALIDATED
       â†“
releasePostsForValidatedMedia()
       â†“
Facebook
```

---

# 40. Instrucciones concretas para Codex

1. Leer primero:
   - `apps/worker/src/video-optimizer.ts`
   - `apps/worker/src/media-processor.ts`
   - tests del Worker
   - config/env parser relevante.

2. No modificar schema Prisma ni migraciones.

3. Implementar cambios en commits lÃ³gicos o al menos bloques claramente separados:
   - metadata;
   - strategy selector;
   - fast-path processing;
   - fallback;
   - observabilidad;
   - tests.

4. Evitar `any` nuevo salvo parseo controlado de JSON de ffprobe.

5. Mantener funciones puras para clasificaciÃ³n y construcciÃ³n de argumentos.

6. No registrar secretos, URLs firmadas ni tokens.

7. Ejecutar:
   - lint;
   - typecheck;
   - tests;
   - build Worker;
   - Docker build del Worker.

8. Reportar al final:
   - archivos modificados;
   - estrategias implementadas;
   - tests aÃ±adidos;
   - variables nuevas;
   - cualquier incompatibilidad encontrada;
   - benchmark si el entorno permite ejecutar FFmpeg.

9. No aumentar `MEDIA_WORKER_CONCURRENCY` como parte del cambio.

10. No eliminar el fallback de full transcode.

---

# 41. Variables sugeridas despuÃ©s del merge

Para Northflank, inicialmente:

```env
VIDEO_SMART_PROCESSING_ENABLED=true

MEDIA_WORKER_CONCURRENCY=1

FFMPEG_PRESET=veryfast
FFMPEG_CRF=23
FFMPEG_THREADS=1

FFMPEG_TIMEOUT_MS=900000

MEDIA_JOB_LOCK_DURATION_MS=300000
MEDIA_JOB_MAX_STALLED_COUNT=2

MEDIA_PROCESSING_LEASE_MS=600000
MEDIA_LEASE_HEARTBEAT_MS=60000
```

DespuÃ©s de medir CPU real:

```env
FFMPEG_THREADS=2
```

solo si existe capacidad suficiente.

---

# 42. Prioridad de impacto

Orden de importancia:

```text
1. Evitar full transcode para H.264/AAC compatible
   IMPACTO: MUY ALTO

2. Copiar vÃ­deo y convertir solo audio
   IMPACTO: ALTO

3. preset fast â†’ veryfast
   IMPACTO: MEDIO/ALTO

4. threads segÃºn CPU
   IMPACTO: MEDIO

5. mÃ©tricas detalladas
   IMPACTO: operacional alto

6. paralelizar thumbnail
   NO HACER todavÃ­a
```

La optimizaciÃ³n principal no debe depender de hardware mÃ¡s potente.

Debe venir de:

```text
hacer menos trabajo.
```

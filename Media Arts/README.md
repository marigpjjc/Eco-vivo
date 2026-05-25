# EcoVivo — Ecosistema de dibujos vivos

Acuario digital interactivo: subes dibujos (fotos o archivos de imagen) y aparecen como criaturas que nadan en pantalla. El servidor procesa cada imagen, quita el fondo y guarda todo en disco para que persista entre sesiones.

---

## Resumen rápido

| Pregunta | Respuesta |
|----------|-----------|
| ¿Qué lenguajes usa? | **JavaScript** (Node.js en el servidor) + **HTML/CSS** en el navegador |
| ¿Frameworks? | No hay React, Vue, etc. Es HTML + JS vanilla y un servidor HTTP mínimo en Node |
| ¿Necesita internet para funcionar? | **No**, una vez instalado (`npm install`) y con el servidor corriendo. Todo corre en tu Mac en `localhost` |
| ¿Cuándo sí hace falta internet? | Solo la **primera vez** para `npm install`, y opcionalmente para cargar **Google Fonts** (si no hay red, el navegador usa fuentes del sistema) |
| ¿Dónde se guardan los dibujos? | Carpeta `uploads/` (PNG + JSON por criatura) |

---

## Lenguajes y tecnologías

### Frontend (`ecosistema_dibujos_vivos.html`)

- **HTML** — estructura: pantalla de subida, pantalla del acuario, zona de arrastre.
- **CSS** — fondo oceánico, burbujas, animaciones, estilos de criaturas.
- **JavaScript (en el navegador)** — sin compilador ni bundler:
  - `fetch` para hablar con el servidor (`/api/upload`, `/api/images`).
  - `FormData` para enviar archivos.
  - `requestAnimationFrame` para el movimiento de nado de cada criatura.
  - `<canvas>` para rayos de luz ambientales.
  - `sessionStorage` para recordar si estabas en “subida” o “acuario” al recargar la pestaña.

### Backend (`server.js`)

- **JavaScript en Node.js** (módulos ES: `import` / `export` en `package.json` con `"type": "module"`).
- Servidor HTTP hecho con el módulo nativo **`http`** de Node (sin Express ni similar).
- APIs REST mínimas + archivos estáticos (HTML e imágenes en `uploads/`).

---

## Librerías (dependencias npm)

Definidas en `package.json`:

| Paquete | Para qué sirve en este proyecto |
|---------|----------------------------------|
| **`sharp`** | Redimensionar imágenes, rotar según EXIF, convertir a PNG, detectar transparencia |
| **`@imgly/background-removal-node`** | Quitar el fondo con un modelo de IA (**ONNX**) que corre **en local** en Node |
| **`heic-convert`** | Convertir fotos **HEIC/HEIF** (iPhone) a PNG antes de procesarlas |

Al instalar `@imgly/background-removal-node` también se traen modelos WASM/ONNX dentro de `node_modules` (varios MB). Eso es lo que usa el servidor para el recorte de fondo **sin llamar a ninguna API en la nube**.

### Módulos nativos de Node (sin instalar aparte)

- `http`, `fs`, `path`, `url`, `crypto` — servidor, archivos, rutas, IDs únicos.

---

## ¿Necesita internet?

### Para usar la app día a día: **no**

1. Ejecutas `npm start` → levanta el servidor en tu máquina.
2. Abres `http://localhost:3000` (o `3001`).
3. Subes imágenes → el servidor procesa y guarda en `uploads/`.
4. El quitar fondo usa modelos **locales** en `node_modules/@imgly/background-removal-node/dist`.

La comunicación es **navegador ↔ tu propio servidor** (`127.0.0.1`). No hay backend en la nube ni claves de API externas en este proyecto.

### Cuándo **sí** conviene tener internet

| Momento | Motivo |
|---------|--------|
| Primera configuración | `npm install` descarga paquetes de npm |
| Tipografía (opcional) | El HTML importa fuentes desde Google Fonts (`fonts.googleapis.com`). Sin red, la página funciona igual con fuentes por defecto del sistema |
| Abrir el HTML como `file://` sin servidor | No es el flujo recomendado; hace falta el servidor en `localhost` para subir y listar imágenes |

### Variable para desactivar quitar fondo (sin IA)

Si quieres procesar más rápido o evitar cargar el modelo ONNX:

```bash
DISABLE_BG_REMOVAL=1 npm start
```

Solo guarda el PNG redimensionado, sin transparencia automática.

---

## Cómo funciona a nivel de código

### Flujo general

```
[Navegador]                         [server.js]                    [Disco]
     |                                    |                            |
     |  POST /api/upload (FormData)       |                            |
     |----------------------------------->|  convertToPngAndRemove...  |
     |                                    |  sharp + heic + imgly      |
     |                                    |--------------------------->| uploads/{uuid}.png
     |                                    |                            | uploads/{uuid}.json
     |  JSON { ok, url, bgRemoved }       |                            |
     |<-----------------------------------|                            |
     |  spawnCreature(url)                |                            |
     |                                    |                            |
     |  GET /api/images                   |                            |
     |----------------------------------->|  lee todos los .json       |
     |<-----------------------------------|                            |
     |  spawnCreature por cada imagen     |                            |
```

### 1. Arranque del servidor (`server.js`)

- Crea la carpeta `uploads/` si no existe.
- Escucha en **dos puertos**: `3000` (por defecto) y `3001` (`PORT` / `PORT_B` con variables de entorno).
- En cada petición, `handleRequest()` decide si es API, HTML principal o archivo en `/uploads/`.

### 2. Subida (`POST /api/upload`)

1. El navegador envía `multipart/form-data` con:
   - `file` — la imagen
   - `name` — nombre de la criatura (opcional)
   - `startX`, `startY`, `size` — posición y tamaño para que al recargar quede igual
2. El servidor parsea el cuerpo manualmente (boundary del multipart; pensado para imágenes pequeñas/medianas).
3. `convertToPngAndRemoveBackground()`:
   - Si es HEIC/HEIF → `heic-convert` → PNG
   - `sharp`: rotar, redimensionar (máx. 1600px), espacio de color sRGB
   - `@imgly/background-removal-node`: quitar fondo → PNG con alpha
4. Guarda `uploads/{uuid}.png` y metadatos en `uploads/{uuid}.json`.
5. Responde `{ ok: true, id, url: "/uploads/....png", bgRemoved }`.

### 3. Listado (`GET /api/images`)

- Lee todos los `*.json` en `uploads/`.
- Devuelve `{ images: [{ id, name, url, createdAt, order, startX, startY, size }, ...] }` ordenados.

### 4. Frontend al cargar

- `loadPersistedCreatures()` → `fetch('/api/images')` → por cada imagen llama `spawnCreature(url, name, meta)`.
- `spawnCreature` crea un `<div>` con `<img>`, elige un comportamiento de nado aleatorio (`horizontal`, `wave`, `circle`, `drift`, `zigzag`) y anima con `requestAnimationFrame`.
- Al subir un archivo nuevo, hace lo mismo tras recibir la URL del servidor.

### 5. Pantallas

- **Subida** (`#pantalla-subida`) — input file, drag & drop, botón “Ir al acuario”.
- **Acuario** (`#pantalla-acuario`) — `#ecosystem` / `#animals-area`, contador de criaturas, canvas de rayos.

`API_BASE` en el HTML:

- Si abres desde `http://localhost:3000` → rutas relativas (`''`).
- Si abres el archivo como `file://` → usa `http://127.0.0.1:3000` por defecto.
- Puedes forzar otro puerto: `?api=http://127.0.0.1:3001`.

---

## Estructura del proyecto

```
Media Arts/
├── README.md                          ← este archivo
├── package.json                       ← nombre del paquete: ecovivo, scripts npm
├── package-lock.json
├── server.js                          ← servidor Node + procesamiento de imágenes
├── ecosistema_dibujos_vivos.html      ← interfaz y animaciones
├── uploads/                           ← dibujos procesados (generado en runtime)
│   ├── {uuid}.png                     ← imagen con fondo quitado (o sin quitar si falló)
│   └── {uuid}.json                    ← metadatos (nombre, posición, tamaño, orden)
└── node_modules/                      ← dependencias (no editar; viene de npm install)
```

Ejemplo de `uploads/{uuid}.json`:

```json
{
  "id": "5027e09b-25cf-4411-b49e-4f43da6364eb",
  "name": "Ana",
  "file": "5027e09b-25cf-4411-b49e-4f43da6364eb.png",
  "createdAt": 1779738801803,
  "order": 0,
  "startX": 80.48,
  "startY": 28.03,
  "size": 83
}
```

---

## API HTTP (referencia)

| Método | Ruta | Descripción |
|--------|------|-------------|
| `GET` | `/` o `/ecosistema_dibujos_vivos.html` | Sirve la página principal |
| `GET` | `/api/images` | Lista criaturas guardadas |
| `POST` | `/api/upload` | Sube y procesa una imagen (`multipart/form-data`) |
| `GET` | `/uploads/{archivo}` | Devuelve PNG (u otro archivo guardado) |

Formatos de entrada aceptados en subida: `.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.svg`, `.heic`, `.heif`.

---

## Requisitos e instalación

- **Node.js** 18+ recomendado (por `fetch`/`Blob` en el servidor y módulos nativos de `sharp`).
- macOS ARM64 ya está cubierto por los binarios que instala npm (`sharp`, ONNX runtime).

```bash
cd "/Users/marianagalvisposada/Desktop/Media Arts"
npm install
npm start
```

Abre en el navegador:

- http://localhost:3000  
- o http://localhost:3001 (mismo proyecto, segundo puerto por si el 3000 está ocupado)

### Variables de entorno opcionales

| Variable | Efecto |
|----------|--------|
| `PORT` | Puerto principal (default `3000`) |
| `PORT_B` | Segundo puerto (default `3001`) |
| `DISABLE_BG_REMOVAL=1` o `true` | No ejecuta el modelo de quitar fondo |

---

## Formato de imagen soportado en subida

PNG, JPG, WebP, GIF, SVG, HEIC y HEIF. La salida guardada en servidor es siempre **PNG** (`{uuid}.png`).

---

## Notas para desarrollo / exposición

- **Rendimiento**: la primera subida tras arrancar puede tardar más (carga del modelo ONNX en memoria).
- **Puerto ocupado**: si ves `EADDRINUSE`, otra terminal ya tiene `node server.js`; ciérrala con Ctrl+C o libera el puerto.
- **Persistencia**: los dibujos viven en `uploads/`; borrar un `.png` y su `.json` quita esa criatura del acuario.
- **Privacidad**: todo queda en tu computadora; ideal para instalaciones offline en sala o galería.

---

## Licencia y créditos

Proyecto de Media Arts / instalación interactiva. Dependencias de terceros con sus propias licencias en `node_modules` (IMG.LY background removal, sharp, heic-convert, etc.).

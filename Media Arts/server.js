import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { randomUUID } from 'crypto';
import { createRequire } from 'module';
import sharp from 'sharp';
import { removeBackground } from '@imgly/background-removal-node';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const require = createRequire(import.meta.url);
/** @type {(opts: { buffer: Buffer; format: 'PNG' }) => Promise<Buffer>} */
const convertHeic = require('heic-convert');

/** Base file:// de los modelos WASM/ONNX (debe ser __dirname, no cwd; codificar espacios en la ruta). */
const IMGLY_DIST = path.join(__dirname, 'node_modules', '@imgly', 'background-removal-node', 'dist');
const IMGLY_PUBLIC_PATH = pathToFileURL(`${IMGLY_DIST}${path.sep}`).href;

const BG_REMOVAL_DISABLED =
  process.env.DISABLE_BG_REMOVAL === '1' || process.env.DISABLE_BG_REMOVAL === 'true';

function isHeicLikeBuffer(buf) {
  if (!buf || buf.length < 12) return false;
  if (buf.toString('ascii', 4, 8) !== 'ftyp') return false;
  const brand = buf.toString('ascii', 8, 12);
  if (brand === 'avif' || brand === 'avis') return false;
  return /^(heic|heix|heim|heis|hevx|hevc|mif1|msf1)/i.test(brand);
}

function shouldDecodeHeic(sourceExt, buf) {
  const e = (sourceExt || '').toLowerCase();
  if (e === '.heic' || e === '.heif') return true;
  return isHeicLikeBuffer(buf);
}

async function decodeHeicToPngBuffer(inputBuffer) {
  const out = await convertHeic({ buffer: inputBuffer, format: 'PNG' });
  return Buffer.isBuffer(out) ? out : Buffer.from(out);
}

async function pngHasMeaningfulTransparency(buf) {
  const meta = await sharp(buf).metadata();
  if (!meta.hasAlpha) return false;
  const stats = await sharp(buf).stats();
  const a = stats.channels[3];
  return a.min < 245;
}

/**
 * Convierte a PNG y quita el fondo.
 * HEIC (iPhone): normaliza a sRGB y aplana alpha raro del decodificador antes del modelo.
 */
async function convertToPngAndRemoveBackground(inputBuffer, sourceExt = '') {
  const fromHeic = shouldDecodeHeic(sourceExt, inputBuffer);
  let raster = inputBuffer;
  if (fromHeic) {
    raster = await decodeHeicToPngBuffer(inputBuffer);
  }

  let pipeline = sharp(raster, {
    failOn: 'none',
    limitInputPixels: 268_435_456,
  })
    .rotate()
    .resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true })
    .toColorspace('srgb');

  if (fromHeic) {
    pipeline = pipeline.flatten({ background: { r: 255, g: 255, b: 255 } });
  }

  const pngBuffer = await pipeline.png({ quality: 95, compressionLevel: 6 }).toBuffer();

  if (BG_REMOVAL_DISABLED) {
    return { buffer: pngBuffer, bgRemoved: false };
  }

  const mattingConfig = {
    publicPath: IMGLY_PUBLIC_PATH,
    model: 'medium',
    output: { format: 'image/png' },
  };

  try {
    const blob = await removeBackground(new Blob([pngBuffer], { type: 'image/png' }), mattingConfig);
    const out = Buffer.from(await blob.arrayBuffer());
    const bgRemoved = await pngHasMeaningfulTransparency(out);
    if (!bgRemoved) {
      console.warn(
        'Quitar fondo: el resultado sigue casi opaco; revisa la imagen o intenta otra foto.',
      );
    }
    return { buffer: out, bgRemoved };
  } catch (err) {
    console.error('Background removal failed (¿arrancaste node desde otra carpeta?):', err);
    return { buffer: pngBuffer, bgRemoved: false };
  }
}

const PORT = process.env.PORT ? Number(process.env.PORT) : 3000;
const PORT_B = process.env.PORT_B ? Number(process.env.PORT_B) : 3001;

const UPLOADS_DIR = path.join(__dirname, 'uploads');
if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });

function contentTypeFor(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.html') return 'text/html; charset=utf-8';
  if (ext === '.js') return 'application/javascript; charset=utf-8';
  if (ext === '.css') return 'text/css; charset=utf-8';
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  if (ext === '.svg') return 'image/svg+xml; charset=utf-8';
  return 'application/octet-stream';
}

function readFileSafe(filePath) {
  try {
    return fs.readFileSync(filePath);
  } catch {
    return null;
  }
}

function listImagesPublic() {
  // Devuelve {id,url,name,createdAt}
  const files = fs.readdirSync(UPLOADS_DIR);
  const result = [];
  for (const f of files) {
    if (!f.endsWith('.json')) continue;
    const jsonPath = path.join(UPLOADS_DIR, f);
    const raw = fs.readFileSync(jsonPath, 'utf8');
    const meta = JSON.parse(raw);
    // meta: {id,name,file}
    const publicUrl = `/uploads/${encodeURIComponent(meta.file)}`;
    // Meta puede no traer order; evitamos NaN y también evitamos que el nombre sea undefined
    const order = Number(meta.order) || 0;
    result.push({
      id: meta.id,
      name: meta.name || null,
      url: publicUrl,
      createdAt: meta.createdAt || null,
      order,
      startX: Number.isFinite(meta.startX) ? meta.startX : null,
      startY: Number.isFinite(meta.startY) ? meta.startY : null,
      size: Number.isFinite(meta.size) ? meta.size : null,
    });
  }
  // ordenar por order o fecha
  result.sort((a,b)=> (a.order - b.order) || ((a.createdAt||0) - (b.createdAt||0)));
  return result;
}

function handleRequest(req, res) {
  // CORS simple
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const url = new URL(req.url, `http://${req.headers.host}`);
  const pathname = url.pathname;

  // --- API ---
  if (req.method === 'GET' && pathname === '/api/images') {
    const images = listImagesPublic();
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ images }));
    return;
  }

  if (req.method === 'POST' && pathname === '/api/upload') {
    // parsea multipart/form-data MUY simple (boundary) para imágenes pequeñas/medias
    // Si tu imagen es muy grande, esto podría fallar. Para tareas sencillas funciona.
    const contentType = req.headers['content-type'] || '';
    const boundaryMatch = contentType.match(/boundary\s*=\s*([^;\s]+)/i);
    if (!boundaryMatch) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'Missing boundary' }));
      return;
    }
    // Algunos navegadores envían boundary entre comillas
    const rawBoundary = boundaryMatch[1].replace(/^["']|["']$/g, '');
    const boundary = '--' + rawBoundary;

    let body = Buffer.alloc(0);
    req.on('data', chunk => {
      body = Buffer.concat([body, chunk]);
    });

    req.on('end', () => {
      void (async () => {
        try {
          const parts = body.toString('binary').split(boundary).slice(1, -1);
        let fileBuf = null;
        let fileName = null;
        let criaturaName = null;
        let order = 0;
        let startX = null;
        let startY = null;
        let size = null;

        for (const p of parts) {
          const part = p.trim();
          if (!part) continue;
          const headerEnd = part.indexOf('\r\n\r\n');
          if (headerEnd === -1) continue;
          const headerStr = part.slice(0, headerEnd);
          const contentStr = part.slice(headerEnd + 4);

          const headers = headerStr.split('\r\n').map(s => s.trim());
          const disp = headers.find(h => h.toLowerCase().startsWith('content-disposition'));
          if (!disp) continue;

          const nameMatch =
            disp.match(/name="([^"]+)"/i) ||
            disp.match(/name=([^;\s]+)/i);
          const fieldName = nameMatch ? nameMatch[1] : null;

          const fileNameMatch =
            disp.match(/filename="([^"]*)"/i) ||
            disp.match(/filename=\s*([^;\r\n]+)/i);
          const candidateFileName = fileNameMatch
            ? fileNameMatch[1].replace(/^["']|["']$/g, '')
            : null;

          if (fieldName === 'name') {
            criaturaName = Buffer.from(contentStr, 'binary').toString('utf8').trim();
          } else if (candidateFileName) {
            fileName = candidateFileName;

            // contentStr está en binary, convertimos a Buffer
            // removemos posible sufijo '\r\n' final
            let clean = contentStr;
            if (clean.endsWith('\r\n')) clean = clean.slice(0, -2);
            fileBuf = Buffer.from(clean, 'binary');
          } else if (fieldName === 'order') {
            const t = Buffer.from(contentStr, 'binary').toString('utf8').trim();
            order = Number(t) || 0;
          } else if (fieldName === 'startX') {
            const t = Buffer.from(contentStr, 'binary').toString('utf8').trim();
            startX = Number(t);
          } else if (fieldName === 'startY') {
            const t = Buffer.from(contentStr, 'binary').toString('utf8').trim();
            startY = Number(t);
          } else if (fieldName === 'size') {
            const t = Buffer.from(contentStr, 'binary').toString('utf8').trim();
            size = Number(t);
          }
        }


        if (!fileBuf || !fileName) {
          res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: false, error: 'No file uploaded' }));
          return;
        }

        const id = randomUUID();
        const ext = path.extname(fileName).toLowerCase() || '.png';
        const safeExts = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.heic', '.heif'];
        if (!safeExts.includes(ext)) {
          res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(
            JSON.stringify({
              ok: false,
              error: 'Formato no soportado. Usa PNG, JPG, WebP, GIF, SVG, HEIC o HEIF.',
            }),
          );
          return;
        }

        let processedBuf;
        let bgRemoved = false;
        try {
          const out = await convertToPngAndRemoveBackground(fileBuf, ext);
          processedBuf = out.buffer;
          bgRemoved = out.bgRemoved;
        } catch (e) {
          console.error('Image processing failed:', e);
          res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(
            JSON.stringify({
              ok: false,
              error: 'No se pudo procesar la imagen. Comprueba que sea un archivo de imagen válido.',
            }),
          );
          return;
        }

        const storedFile = `${id}.png`;
        const imgPath = path.join(UPLOADS_DIR, storedFile);

        fs.writeFileSync(imgPath, processedBuf);

        const meta = {
          id,
          name: criaturaName && criaturaName.trim() ? criaturaName.trim() : null,
          file: storedFile,
          createdAt: Date.now(),
          order,
          startX: Number.isFinite(startX) ? startX : null,
          startY: Number.isFinite(startY) ? startY : null,
          size: Number.isFinite(size) ? size : null,
        };

        const metaPath = path.join(UPLOADS_DIR, `${id}.json`);
        fs.writeFileSync(metaPath, JSON.stringify(meta), 'utf8');

        res.writeHead(201, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: true, id, url: `/uploads/${storedFile}`, bgRemoved }));
      } catch (e) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'Upload parse error' }));
      }
      })();
    });
    return;
  }

  // --- Static files ---
  if (pathname === '/' || pathname === '/index.html' || pathname === '/ecosistema_dibujos_vivos.html') {
    const target = path.join(__dirname, 'ecosistema_dibujos_vivos.html');
    const data = readFileSafe(target);
    if (!data) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(data);
    return;
  }

  if (pathname.startsWith('/uploads/')) {
    const rel = pathname.replace('/uploads/', '');
    const filePath = path.join(UPLOADS_DIR, decodeURIComponent(rel));
    if (!fs.existsSync(filePath)) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    const data = readFileSafe(filePath);
    if (!data) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': contentTypeFor(filePath) });
    res.end(data);
    return;
  }

  // fallback: sirve archivos del root
  const filePath = path.join(__dirname, pathname);
  if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
    const data = readFileSafe(filePath);
    if (!data) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': contentTypeFor(filePath) });
    res.end(data);
    return;
  }

  res.writeHead(404);
  res.end('Not found');
}

function startServer(port) {
  const server = http.createServer(handleRequest);
  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(
        `[ecovivo] El puerto ${port} ya está en uso (seguramente otra ventana con node server.js).`,
      );
      console.error(`  Opción A: ve a esa terminal y pulsa Ctrl+C.`);
      console.error(`  Opción B: en Mac, libera el puerto: kill $(lsof -ti :${port})`);
      process.exit(1);
    }
    throw err;
  });
  server.listen(port, '0.0.0.0', () => {
    console.log(`Server listening on http://localhost:${port}`);
  });
}

startServer(PORT);
startServer(PORT_B);

console.log('Uploads stored in:', UPLOADS_DIR);
console.log('Background removal assets:', IMGLY_DIST);


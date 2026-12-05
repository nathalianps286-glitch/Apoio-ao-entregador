import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import { GoogleGenAI, Type } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

function isUsableApiKey(val: string | undefined): boolean {
  const k = String(val || '').trim();
  if (!k || k.length < 16) return false;
  if (/^(MY_|YOUR_|PLACEHOLDER|REPLACE_|INSERT_|TEST_|DEMO_KEY)/i.test(k)) return false;
  if (k === 'undefined' || k === 'null') return false;
  return true;
}

function getMapsApiKey(): string {
  const candidates = [
    process.env.GOOGLE_MAPS_API_KEY,
    process.env.VITE_GOOGLE_MAPS_API_KEY,
  ];
  for (const c of candidates) {
    if (isUsableApiKey(c)) return c!.trim();
  }
  return '';
}

function isApiKeyErrorText(raw: string): boolean {
  return /API[_\s-]*key|INVALID_ARGUMENT|API_KEY_INVALID|InvalidKeyMapError|pass a valid API key|REQUEST_DENIED|PERMISSION_DENIED|not authorized to use this API|GEMINI_API_KEY/i.test(
    raw
  );
}

function sanitizeServerError(err: unknown, fallbackPtBr: string): string {
  const raw = err instanceof Error ? err.message : String(err || '');
  if (!raw || isApiKeyErrorText(raw) || raw.trim().startsWith('{')) {
    return fallbackPtBr;
  }
  return raw;
}

function createGeminiClient() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!isUsableApiKey(apiKey)) {
    throw new Error('UNCONFIGURED_GEMINI_KEY');
  }
  return new GoogleGenAI({
    apiKey: apiKey!.trim(),
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function safeParseModelJson<T>(raw: string | undefined, fallback: T): T {
  const text = String(raw || '').trim();
  if (!text) return fallback;
  const cleaned = text
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try {
    return JSON.parse(cleaned) as T;
  } catch {
    const startObj = cleaned.indexOf('{');
    const endObj = cleaned.lastIndexOf('}');
    if (startObj >= 0 && endObj > startObj) {
      try {
        return JSON.parse(cleaned.slice(startObj, endObj + 1)) as T;
      } catch {
        return fallback;
      }
    }
    return fallback;
  }
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '25mb' }));

  // Directory for hosting the user's ready Android APK file and synced orders
  const apkDir = path.resolve(__dirname, 'public', 'apk');
  const apkFilePath = path.join(apkDir, 'apoio-entregador-flutuante.apk');
  const apkMetaPath = path.join(apkDir, 'apk-meta.json');
  const apkOrdersPath = path.join(apkDir, 'apk-orders.json');

  function ensureApkDir() {
    if (!fs.existsSync(apkDir)) {
      fs.mkdirSync(apkDir, { recursive: true });
    }
  }

  interface ApkMetadata {
    hasFile: boolean;
    fileName: string;
    sizeBytes: number;
    uploadedAt: string;
    packageName: string;
    launcherActivity?: string;
    externalUrl: string;
  }

  function normalizeApkExternalUrl(rawUrl: string): string {
    let url = String(rawUrl || '').trim();
    if (!url) return '';
    if (!/^https?:\/\//i.test(url)) {
      url = `https://${url}`;
    }
    // Convert Google Drive share links into direct download links automatically
    const driveFileMatch = url.match(/drive\.google\.com\/file\/d\/([a-zA-Z0-9_-]+)/i);
    if (driveFileMatch?.[1]) {
      return `https://drive.google.com/uc?export=download&id=${driveFileMatch[1]}`;
    }
    const driveOpenMatch = url.match(/drive\.google\.com\/open\?id=([a-zA-Z0-9_-]+)/i);
    if (driveOpenMatch?.[1]) {
      return `https://drive.google.com/uc?export=download&id=${driveOpenMatch[1]}`;
    }
    // Convert Dropbox ?dl=0 to ?dl=1 for direct download
    if (/dropbox\.com\//i.test(url) && url.includes('dl=0')) {
      return url.replace('dl=0', 'dl=1');
    }
    return url;
  }

  /**
   * Automatically extracts the Android packageName (and launcher activity if present)
   * from AndroidManifest.xml inside a compiled .apk ZIP archive using pure Node.js + zlib.
   */
  function extractPackageNameFromApk(apkPath: string): {
    packageName?: string;
    launcherActivity?: string;
  } {
    try {
      if (!fs.existsSync(apkPath)) return {};
      const buf = fs.readFileSync(apkPath);
      if (buf.length < 30 || buf.readUInt32LE(0) !== 0x04034b50) {
        return {};
      }

      // Find AndroidManifest.xml via Central Directory (from End of Central Directory record)
      let manifestBuf: Buffer | null = null;
      const maxSearch = Math.min(buf.length, 65557);
      let eocdOffset = -1;
      for (let i = buf.length - 22; i >= buf.length - maxSearch && i >= 0; i--) {
        if (buf.readUInt32LE(i) === 0x06054b50) {
          eocdOffset = i;
          break;
        }
      }

      if (eocdOffset >= 0) {
        const cdEntries = buf.readUInt16LE(eocdOffset + 10);
        const cdOffset = buf.readUInt32LE(eocdOffset + 16);
        let ptr = cdOffset;
        for (let e = 0; e < cdEntries && ptr + 46 <= buf.length; e++) {
          if (buf.readUInt32LE(ptr) !== 0x02014b50) break;
          const method = buf.readUInt16LE(ptr + 10);
          const compSize = buf.readUInt32LE(ptr + 20);
          const nameLen = buf.readUInt16LE(ptr + 28);
          const extraLen = buf.readUInt16LE(ptr + 30);
          const commentLen = buf.readUInt16LE(ptr + 32);
          const localHeaderOffset = buf.readUInt32LE(ptr + 42);
          const entryName = buf.toString('utf8', ptr + 46, ptr + 46 + nameLen);

          if (entryName === 'AndroidManifest.xml' && localHeaderOffset + 30 <= buf.length) {
            const localNameLen = buf.readUInt16LE(localHeaderOffset + 26);
            const localExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
            const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
            const rawSlice = buf.subarray(dataStart, dataStart + compSize);
            if (method === 0) {
              manifestBuf = rawSlice;
            } else if (method === 8) {
              manifestBuf = zlib.inflateRawSync(rawSlice);
            }
            break;
          }
          ptr += 46 + nameLen + extraLen + commentLen;
        }
      }

      if (!manifestBuf || manifestBuf.length < 36) return {};

      // Parse Android Binary XML (AXML) String Pool & <manifest package="...">
      if (manifestBuf.readUInt16LE(0) !== 0x0003) return {};
      const xmlHeaderSize = manifestBuf.readUInt16LE(2);
      const spOffset = xmlHeaderSize;
      if (manifestBuf.readUInt16LE(spOffset) !== 0x0001) return {};

      const spHeaderSize = manifestBuf.readUInt16LE(spOffset + 2);
      const spChunkSize = manifestBuf.readUInt32LE(spOffset + 4);
      const stringCount = manifestBuf.readUInt32LE(spOffset + 8);
      const flags = manifestBuf.readUInt32LE(spOffset + 16);
      const stringsStart = manifestBuf.readUInt32LE(spOffset + 20);
      const isUtf8 = (flags & 0x100) !== 0;

      const strings: string[] = [];
      const offsetsBase = spOffset + spHeaderSize;
      const poolBase = spOffset + stringsStart;

      for (let i = 0; i < stringCount; i++) {
        if (offsetsBase + i * 4 + 4 > manifestBuf.length) break;
        const strRel = manifestBuf.readUInt32LE(offsetsBase + i * 4);
        let p = poolBase + strRel;
        if (p >= manifestBuf.length) {
          strings.push('');
          continue;
        }
        if (isUtf8) {
          // UTF-8 length encoded as 1 or 2 bytes (char len, then byte len)
          const charLen1 = manifestBuf[p++];
          if (charLen1 & 0x80) p++;
          let byteLen = manifestBuf[p++];
          if (byteLen & 0x80) {
            byteLen = ((byteLen & 0x7f) << 8) | manifestBuf[p++];
          }
          strings.push(manifestBuf.toString('utf8', p, Math.min(manifestBuf.length, p + byteLen)));
        } else {
          // UTF-16LE length encoded as 1 or 2 uint16s
          let charLen = manifestBuf.readUInt16LE(p);
          p += 2;
          if (charLen & 0x8000) {
            charLen = ((charLen & 0x7fff) << 16) | manifestBuf.readUInt16LE(p);
            p += 2;
          }
          const byteLen = charLen * 2;
          strings.push(
            manifestBuf.toString('utf16le', p, Math.min(manifestBuf.length, p + byteLen))
          );
        }
      }

      // Walk XML chunks after String Pool to find <manifest package="...">
      let chunkPtr = spOffset + spChunkSize;
      let detectedPkg = '';
      let firstActivity = '';

      while (chunkPtr + 8 <= manifestBuf.length) {
        const chunkType = manifestBuf.readUInt16LE(chunkPtr);
        const chunkSize = manifestBuf.readUInt32LE(chunkPtr + 4);
        if (chunkSize < 8) break;

        if (chunkType === 0x0102 && chunkPtr + 36 <= manifestBuf.length) {
          // RES_XML_START_ELEMENT_TYPE
          const nameIdx = manifestBuf.readInt32LE(chunkPtr + 20);
          const attrStart = manifestBuf.readUInt16LE(chunkPtr + 24);
          const attrSize = manifestBuf.readUInt16LE(chunkPtr + 26);
          const attrCount = manifestBuf.readUInt16LE(chunkPtr + 28);
          const elemName = strings[nameIdx] || '';

          const attrBase = chunkPtr + 16 + attrStart;
          for (let a = 0; a < attrCount; a++) {
            const aPtr = attrBase + a * (attrSize || 20);
            if (aPtr + 20 > manifestBuf.length) break;
            const aNameIdx = manifestBuf.readInt32LE(aPtr + 4);
            const aRawValIdx = manifestBuf.readInt32LE(aPtr + 8);
            const aDataType = manifestBuf[aPtr + 15];
            const aDataVal = manifestBuf.readInt32LE(aPtr + 16);
            const aName = strings[aNameIdx] || '';
            const strVal =
              aRawValIdx >= 0 && aRawValIdx < strings.length
                ? strings[aRawValIdx]
                : aDataType === 0x03 && aDataVal >= 0 && aDataVal < strings.length
                ? strings[aDataVal]
                : '';

            if (elemName === 'manifest' && aName === 'package' && strVal) {
              detectedPkg = strVal;
            } else if (
              (elemName === 'activity' || elemName === 'activity-alias') &&
              aName === 'name' &&
              strVal &&
              !firstActivity
            ) {
              firstActivity = strVal;
            }
          }
        }
        chunkPtr += chunkSize;
      }

      // Fallback regex scan over string pool if manifest tag wasn't matched
      if (!detectedPkg) {
        const candidate = strings.find(
          (s) =>
            /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*){2,}$/.test(s) &&
            !s.startsWith('android.') &&
            !s.startsWith('androidx.') &&
            !s.startsWith('com.google.') &&
            !s.startsWith('kotlin.') &&
            !s.startsWith('kotlinx.') &&
            !s.startsWith('org.jetbrains.')
        );
        if (candidate) detectedPkg = candidate;
      }

      return {
        packageName: detectedPkg || undefined,
        launcherActivity: firstActivity || undefined,
      };
    } catch {
      return {};
    }
  }

  function readApkMeta(): ApkMetadata {
    try {
      ensureApkDir();
      const fileExists = fs.existsSync(apkFilePath);
      const stat = fileExists ? fs.statSync(apkFilePath) : null;
      if (fs.existsSync(apkMetaPath)) {
        const raw = JSON.parse(fs.readFileSync(apkMetaPath, 'utf-8')) as Partial<ApkMetadata>;
        return {
          hasFile: fileExists,
          fileName: raw.fileName || 'apoio-entregador-flutuante.apk',
          sizeBytes: stat ? stat.size : raw.sizeBytes || 0,
          uploadedAt: raw.uploadedAt || (stat ? stat.mtime.toISOString() : ''),
          packageName: raw.packageName || '',
          launcherActivity: raw.launcherActivity || '',
          externalUrl: raw.externalUrl || '',
        };
      }
      return {
        hasFile: fileExists,
        fileName: 'apoio-entregador-flutuante.apk',
        sizeBytes: stat ? stat.size : 0,
        uploadedAt: stat ? stat.mtime.toISOString() : '',
        packageName: '',
        launcherActivity: '',
        externalUrl: '',
      };
    } catch {
      return {
        hasFile: false,
        fileName: 'apoio-entregador-flutuante.apk',
        sizeBytes: 0,
        uploadedAt: '',
        packageName: '',
        launcherActivity: '',
        externalUrl: '',
      };
    }
  }

  function writeApkMeta(partial: Partial<ApkMetadata>) {
    ensureApkDir();
    const current = readApkMeta();
    const updated: ApkMetadata = { ...current, ...partial };
    fs.writeFileSync(apkMetaPath, JSON.stringify(updated, null, 2), 'utf-8');
    return updated;
  }

  const handleApkInfo = (_req: express.Request, res: express.Response) => {
    const meta = readApkMeta();
    // Auto-extract packageName if an APK file exists but packageName wasn't extracted yet
    if (
      meta.hasFile &&
      (!meta.packageName || meta.packageName === 'com.apoioentregador.flutuante')
    ) {
      const extracted = extractPackageNameFromApk(apkFilePath);
      if (extracted.packageName) {
        return res.json(
          writeApkMeta({
            packageName: extracted.packageName,
            launcherActivity: extracted.launcherActivity || meta.launcherActivity,
          })
        );
      }
    }
    return res.json(meta);
  };

  app.get('/api/apk/info', handleApkInfo);
  app.get('/api/apk/status', handleApkInfo);

  // Chunked JSON upload endpoint (immune to reverse-proxy body limits and Android MIME quirks)
  app.post('/api/apk/upload-chunk', (req, res) => {
    try {
      ensureApkDir();
      const {
        uploadId,
        fileName = 'apoio-entregador-flutuante.apk',
        chunkIndex = 0,
        totalChunks = 1,
        chunkBase64 = '',
        packageName = '',
      } = req.body as {
        uploadId?: string;
        fileName?: string;
        chunkIndex?: number;
        totalChunks?: number;
        chunkBase64?: string;
        packageName?: string;
      };

      if (!uploadId || !chunkBase64) {
        return res.status(400).json({ error: 'Dados do bloco da APK inválidos.' });
      }

      const safeUploadId = String(uploadId).replace(/[^a-zA-Z0-9_-]/g, '');
      const tempFilePath = path.join(apkDir, `upload-${safeUploadId}.part`);

      const chunkBuf = Buffer.from(chunkBase64, 'base64');
      if (chunkIndex === 0 && fs.existsSync(tempFilePath)) {
        fs.unlinkSync(tempFilePath);
      }
      fs.appendFileSync(tempFilePath, chunkBuf);

      const isLastChunk = Number(chunkIndex) + 1 >= Number(totalChunks);
      if (!isLastChunk) {
        return res.json({
          ok: true,
          partial: true,
          chunkIndex,
          totalChunks,
        });
      }

      // Finalize upload
      if (fs.existsSync(apkFilePath)) {
        fs.unlinkSync(apkFilePath);
      }
      fs.renameSync(tempFilePath, apkFilePath);
      const stat = fs.statSync(apkFilePath);

      const rawName = String(fileName || 'apoio-entregador-flutuante.apk').trim();
      const cleanedName =
        rawName.replace(/[^a-zA-Z0-9._-]/g, '_') || 'apoio-entregador-flutuante.apk';
      const finalFileName = cleanedName.toLowerCase().endsWith('.apk')
        ? cleanedName
        : `${cleanedName}.apk`;

      // Automatically detect Android packageName and MainActivity from AndroidManifest.xml inside the APK
      const extracted = extractPackageNameFromApk(apkFilePath);
      const userPkg = String(packageName || '').trim();
      const resolvedPkg =
        extracted.packageName ||
        (userPkg && userPkg !== 'com.apoioentregador.flutuante' ? userPkg : '');

      const meta = writeApkMeta({
        hasFile: true,
        fileName: finalFileName,
        sizeBytes: stat.size,
        uploadedAt: new Date().toISOString(),
        packageName: resolvedPkg,
        launcherActivity: extracted.launcherActivity || '',
      });

      return res.json({ ok: true, partial: false, meta });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Erro ao gravar arquivo APK.';
      return res.status(500).json({ error: message });
    }
  });

  app.post('/api/apk/config', (req, res) => {
    try {
      const { packageName, externalUrl } = req.body as {
        packageName?: string;
        externalUrl?: string;
      };
      const normalizedUrl =
        typeof externalUrl === 'string' ? normalizeApkExternalUrl(externalUrl) : undefined;
      const meta = writeApkMeta({
        ...(typeof packageName === 'string' ? { packageName: packageName.trim() } : {}),
        ...(typeof normalizedUrl === 'string' ? { externalUrl: normalizedUrl } : {}),
      });
      res.json({ ok: true, meta });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Erro ao salvar configuração da APK.';
      res.status(500).json({ error: message });
    }
  });

  const sendPortableHtmlApp = (res: express.Response) => {
    const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
  <meta name="theme-color" content="#0f172a" />
  <meta name="mobile-web-app-capable" content="yes" />
  <meta name="apple-mobile-web-app-capable" content="yes" />
  <title>Apoio ao Entregador — App Portátil</title>
  <style>
    body { background: #020617; color: #f8fafc; font-family: system-ui, -apple-system, sans-serif; margin: 0; padding: 20px; }
    .box { max-width: 540px; margin: 24px auto; background: #0f172a; border: 1px solid #1e293b; border-radius: 16px; padding: 20px; }
    h1 { font-size: 18px; margin: 0 0 8px; }
    p { font-size: 13px; color: #94a3b8; line-height: 1.5; }
  </style>
</head>
<body>
  <div class="box">
    <h1>Apoio ao Entregador — App Portátil Offline</h1>
    <p>Arquivo portátil baixado com sucesso. Abra este arquivo no navegador do celular ou computador para consultar sua rota offline.</p>
  </div>
</body>
</html>`;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="Apoio-ao-Entregador-App.html"');
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).send(html);
  };

  const handleApkDownload = (_req: express.Request, res: express.Response) => {
    const meta = readApkMeta();
    if (!meta.hasFile || !fs.existsSync(apkFilePath)) {
      if (meta.externalUrl) {
        return res.redirect(meta.externalUrl);
      }
      return sendPortableHtmlApp(res);
    }
    res.setHeader('Content-Type', 'application/vnd.android.package-archive');
    res.setHeader('Content-Disposition', `attachment; filename="${meta.fileName}"`);
    res.setHeader('Cache-Control', 'no-store');
    return res.sendFile(apkFilePath);
  };

  app.get('/api/apk/download', handleApkDownload);
  app.get('/api/apk/download/:fileName', handleApkDownload);
  app.get('/api/app/download', (_req, res) => sendPortableHtmlApp(res));

  // Webhook / bridge endpoint so the Android APK can push captured orders directly to the app
  app.get('/api/apk/orders', (_req, res) => {
    try {
      ensureApkDir();
      if (!fs.existsSync(apkOrdersPath)) {
        return res.json({ orders: [] });
      }
      const orders = JSON.parse(fs.readFileSync(apkOrdersPath, 'utf-8'));
      return res.json({ orders: Array.isArray(orders) ? orders : [] });
    } catch {
      return res.json({ orders: [] });
    }
  });

  app.post('/api/apk/orders', (req, res) => {
    try {
      ensureApkDir();
      const incoming = Array.isArray(req.body)
        ? req.body
        : Array.isArray(req.body?.orders)
        ? req.body.orders
        : [req.body];

      const existing = fs.existsSync(apkOrdersPath)
        ? (JSON.parse(fs.readFileSync(apkOrdersPath, 'utf-8')) as Array<Record<string, unknown>>)
        : [];

      const merged = [...incoming.filter(Boolean), ...existing].slice(0, 500);
      fs.writeFileSync(apkOrdersPath, JSON.stringify(merged, null, 2), 'utf-8');
      return res.json({ ok: true, count: merged.length });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Erro ao receber pedidos da APK.';
      return res.status(500).json({ error: message });
    }
  });

  app.delete('/api/apk/orders', (_req, res) => {
    try {
      ensureApkDir();
      if (fs.existsSync(apkOrdersPath)) {
        fs.unlinkSync(apkOrdersPath);
      }
      return res.json({ ok: true });
    } catch {
      return res.json({ ok: true });
    }
  });

  app.get('/api/config/maps', (_req, res) => {
    res.json({ apiKey: getMapsApiKey() });
  });

  async function searchNominatimBrazil(query: string, limit = 6) {
    try {
      const q = query.trim();
      if (q.length < 2) return [];
      const url = `https://nominatim.openstreetmap.org/search?format=json&addressdetails=1&countrycodes=br&limit=${limit}&q=${encodeURIComponent(
        q
      )}`;
      const resp = await fetch(url, {
        headers: {
          'User-Agent': 'RotaVozLogisticsApp/1.0 (https://rotavoz.app)',
          'Accept-Language': 'pt-BR,pt;q=0.9',
        },
      });
      if (!resp.ok) return [];
      const data = (await resp.json()) as Array<{
        place_id?: number;
        display_name?: string;
        name?: string;
        lat?: string;
        lon?: string;
        address?: {
          road?: string;
          house_number?: string;
          suburb?: string;
          neighbourhood?: string;
          city?: string;
          town?: string;
          municipality?: string;
          state?: string;
          postcode?: string;
        };
      }>;
      if (!Array.isArray(data)) return [];
      return data
        .map((item) => {
          const lat = Number(item.lat);
          const lng = Number(item.lon);
          if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
          const a = item.address || {};
          const streetLine = [a.road, a.house_number].filter(Boolean).join(', ');
          const cityLine = [
            a.suburb || a.neighbourhood,
            a.city || a.town || a.municipality,
            a.state,
          ]
            .filter(Boolean)
            .join(', ');
          const mainText =
            (item.name && item.name.trim()) ||
            streetLine ||
            (item.display_name || '').split(',')[0]?.trim() ||
            q;
          const secondaryText =
            [streetLine && streetLine !== mainText ? streetLine : '', cityLine, a.postcode]
              .filter(Boolean)
              .join(' - ') ||
            item.display_name ||
            '';
          const formattedAddress =
            secondaryText && !secondaryText.toLowerCase().includes(mainText.toLowerCase())
              ? `${mainText} — ${secondaryText}`
              : item.display_name || mainText;
          return {
            placeId: `osm-${item.place_id || `${lat}-${lng}`}`,
            mainText,
            secondaryText,
            fullText: formattedAddress,
            displayName: mainText,
            formattedAddress,
            label: formattedAddress,
            lat,
            lng,
          };
        })
        .filter((x): x is NonNullable<typeof x> => Boolean(x));
    } catch {
      return [];
    }
  }

  app.post('/api/geocode', async (req, res) => {
    try {
      const apiKey = getMapsApiKey();
      const {
        address,
        street: rawStreet,
        number: rawNumber,
        neighborhood: rawNeighborhood,
        city: rawCity,
        cep: rawCep,
      } = req.body as {
        address?: string;
        street?: string;
        number?: string;
        neighborhood?: string;
        city?: string;
        cep?: string;
      };

      const baseAddress = typeof address === 'string' ? address.trim() : '';
      let street = typeof rawStreet === 'string' ? rawStreet.trim() : '';
      const number = typeof rawNumber === 'string' ? rawNumber.trim() : '';
      let neighborhood = typeof rawNeighborhood === 'string' ? rawNeighborhood.trim() : '';
      let city = typeof rawCity === 'string' ? rawCity.trim() : '';

      // Extract 8-digit Brazilian CEP from explicit field or address string
      const cepDigits = (
        (typeof rawCep === 'string' ? rawCep : '') ||
        (baseAddress.match(/\b(\d{5})-?(\d{3})\b/)?.[0] ?? '')
      ).replace(/\D/g, '');
      const hasValidCep = cepDigits.length === 8;
      const formattedCep = hasValidCep
        ? `${cepDigits.slice(0, 5)}-${cepDigits.slice(5)}`
        : '';

      if (!baseAddress && !street && !hasValidCep) {
        return res.status(400).json({ error: 'Endereço inválido.' });
      }

      // Stage 0: Enrich missing street/neighborhood/city from ViaCEP when CEP is available
      if (hasValidCep && (!street || !neighborhood || !city)) {
        try {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 2200);
          const viaCepResp = await fetch(`https://viacep.com.br/ws/${cepDigits}/json/`, {
            signal: controller.signal,
          });
          clearTimeout(timer);
          if (viaCepResp.ok) {
            const viaData = (await viaCepResp.json()) as {
              erro?: boolean;
              logradouro?: string;
              bairro?: string;
              localidade?: string;
              uf?: string;
            };
            if (!viaData.erro) {
              if (!street && viaData.logradouro) street = viaData.logradouro.trim();
              if (!neighborhood && viaData.bairro) neighborhood = viaData.bairro.trim();
              if (!city && viaData.localidade) {
                city = viaData.uf
                  ? `${viaData.localidade.trim()} - ${viaData.uf.trim()}`
                  : viaData.localidade.trim();
              }
            }
          }
        } catch {
          // Ignore timeout or network issue on ViaCEP enrichment
        }
      }

      // Build the most explicit Brazilian address query possible
      const structuredParts = [
        street ? (number && number.toUpperCase() !== 'S/N' ? `${street}, ${number}` : street) : '',
        neighborhood,
        city,
        formattedCep,
        'Brasil',
      ].filter(Boolean);

      const primaryQuery =
        structuredParts.length >= 3
          ? structuredParts.join(', ')
          : formattedCep && !baseAddress.includes(formattedCep)
          ? `${baseAddress}, ${formattedCep}, Brasil`
          : baseAddress;

      const rankLocationType = (locType?: string, types?: string[]): number => {
        const t = locType || '';
        const hasStreetLevel = (types || []).some((tp) =>
          ['street_address', 'premise', 'subpremise', 'route', 'intersection', 'establishment', 'point_of_interest'].includes(tp)
        );
        if (t === 'ROOFTOP') return 40 + (hasStreetLevel ? 5 : 0);
        if (t === 'RANGE_INTERPOLATED') return 30 + (hasStreetLevel ? 5 : 0);
        if (t === 'GEOMETRIC_CENTER') return 20 + (hasStreetLevel ? 5 : 0);
        return hasStreetLevel ? 15 : 10;
      };

      if (apiKey) {
        type GeocodeCandidate = {
          formatted_address: string;
          place_id?: string;
          types?: string[];
          geometry?: {
            location?: { lat: number; lng: number };
            location_type?: string;
          };
        };

        const runGeocodeQuery = async (queryText: string, withPostalComponent: boolean) => {
          const components = withPostalComponent && hasValidCep
            ? `&components=${encodeURIComponent(`country:BR|postal_code:${formattedCep}`)}`
            : '&components=country:BR';
          const url = `https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(
            queryText
          )}${components}&region=br&language=pt-BR&key=${encodeURIComponent(apiKey)}`;

          const response = await fetch(url);
          if (response.status === 429) {
            return { quotaExceeded: true as const, candidates: [] as GeocodeCandidate[] };
          }
          const data = (await response.json()) as {
            status: string;
            results?: GeocodeCandidate[];
            error_message?: string;
          };
          if (data.status === 'OVER_QUERY_LIMIT' || data.status === 'OVER_DAILY_LIMIT') {
            return { quotaExceeded: true as const, candidates: [] as GeocodeCandidate[] };
          }
          return {
            quotaExceeded: false as const,
            candidates: Array.isArray(data.results) ? data.results : [],
          };
        };

        // Pass 1: Query with full address + postal code component filter if available
        let pass = await runGeocodeQuery(primaryQuery, hasValidCep);
        if (pass.quotaExceeded) {
          return res.status(429).json({ quotaExceeded: true, error: 'Quota excedida.' });
        }

        // If postal code filter was too strict or returned only approximate postal centroid, also try without strict postal component
        const bestPass1 = [...pass.candidates].sort(
          (a, b) =>
            rankLocationType(b.geometry?.location_type, b.types) -
            rankLocationType(a.geometry?.location_type, a.types)
        )[0];

        if (
          hasValidCep &&
          (!bestPass1 || rankLocationType(bestPass1.geometry?.location_type, bestPass1.types) < 30)
        ) {
          const passNoPostalComp = await runGeocodeQuery(primaryQuery, false);
          if (passNoPostalComp.quotaExceeded) {
            return res.status(429).json({ quotaExceeded: true, error: 'Quota excedida.' });
          }
          pass = {
            quotaExceeded: false,
            candidates: [...pass.candidates, ...passNoPostalComp.candidates],
          };
        }

        const sortedCandidates = [...pass.candidates]
          .filter((c) => c.geometry?.location && Number.isFinite(c.geometry.location.lat))
          .sort(
            (a, b) =>
              rankLocationType(b.geometry?.location_type, b.types) -
              rankLocationType(a.geometry?.location_type, a.types)
          );

        const bestCandidate = sortedCandidates[0];
        const bestScore = bestCandidate
          ? rankLocationType(bestCandidate.geometry?.location_type, bestCandidate.types)
          : 0;

        // Pass 2: If Geocoding returned ROOFTOP or RANGE_INTERPOLATED, return immediately
        if (bestCandidate?.geometry?.location && bestScore >= 30) {
          return res.json({
            lat: bestCandidate.geometry.location.lat,
            lng: bestCandidate.geometry.location.lng,
            formattedAddress: bestCandidate.formatted_address,
            locationType: bestCandidate.geometry.location_type || 'ROOFTOP',
            placeId: bestCandidate.place_id,
          });
        }

        // Pass 3: Try Google Places API (New) Text Search for exact building/number/condo precision
        try {
          const placesResp = await fetch('https://places.googleapis.com/v1/places:searchText', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Goog-Api-Key': apiKey,
              'X-Goog-FieldMask':
                'places.id,places.displayName,places.formattedAddress,places.location',
            },
            body: JSON.stringify({
              textQuery: primaryQuery,
              languageCode: 'pt-BR',
              regionCode: 'BR',
              maxResultCount: 1,
            }),
          });
          if (placesResp.ok) {
            const placesData = (await placesResp.json()) as {
              places?: Array<{
                id?: string;
                formattedAddress?: string;
                location?: { latitude?: number; longitude?: number };
              }>;
            };
            const topPlace = placesData.places?.[0];
            if (
              typeof topPlace?.location?.latitude === 'number' &&
              typeof topPlace?.location?.longitude === 'number'
            ) {
              return res.json({
                lat: topPlace.location.latitude,
                lng: topPlace.location.longitude,
                formattedAddress:
                  topPlace.formattedAddress ||
                  bestCandidate?.formatted_address ||
                  primaryQuery,
                locationType: 'ROOFTOP',
                placeId: topPlace.id,
              });
            }
          }
        } catch {
          // Fall through to bestCandidate or Nominatim
        }

        if (bestCandidate?.geometry?.location) {
          return res.json({
            lat: bestCandidate.geometry.location.lat,
            lng: bestCandidate.geometry.location.lng,
            formattedAddress: bestCandidate.formatted_address,
            locationType: bestCandidate.geometry.location_type || 'GEOMETRIC_CENTER',
            placeId: bestCandidate.place_id,
          });
        }
      }

      // Fallback via OpenStreetMap Nominatim (Brazil)
      const cleanQuery = primaryQuery.replace(/,\s*brasil\s*$/i, '').trim();
      let osmResults = await searchNominatimBrazil(cleanQuery, 1);
      if (osmResults.length === 0 && street && city) {
        osmResults = await searchNominatimBrazil(
          `${street}${number && number !== 'S/N' ? ` ${number}` : ''}, ${city}`,
          1
        );
      }
      if (osmResults.length === 0 && street) {
        osmResults = await searchNominatimBrazil(
          city ? `${street}, ${city}` : street,
          1
        );
      }
      if (osmResults.length === 0 && city) {
        osmResults = await searchNominatimBrazil(city, 1);
      }
      if (osmResults.length > 0) {
        return res.json({
          lat: osmResults[0].lat,
          lng: osmResults[0].lng,
          formattedAddress: osmResults[0].formattedAddress,
          locationType: 'OSM_NOMINATIM',
        });
      }

      return res.status(404).json({ error: 'Endereço não localizado. Verifique a rua ou cidade informada.' });
    } catch (err) {
      return res.status(500).json({
        error: sanitizeServerError(err, 'Não foi possível localizar este endereço no mapa.'),
      });
    }
  });

  // Places API (New): Autocomplete suggestions by place name or street address
  // Docs: https://developers.google.com/maps/documentation/places/web-service/place-autocomplete?utm_campaign=gmp_mcp_codeassist_v1_aistudio
  app.post('/api/places/autocomplete', async (req, res) => {
    try {
      const apiKey = getMapsApiKey();
      const { input, sessionToken } = req.body as { input?: string; sessionToken?: string };
      const trimmed = String(input || '').trim();
      if (trimmed.length < 2) {
        return res.json({ suggestions: [] });
      }

      if (apiKey) {
        const body: Record<string, unknown> = {
          input: trimmed,
          languageCode: 'pt-BR',
          includedRegionCodes: ['br'],
        };
        if (sessionToken && typeof sessionToken === 'string') {
          body.sessionToken = sessionToken;
        }

        const response = await fetch('https://places.googleapis.com/v1/places:autocomplete', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Goog-Api-Key': apiKey,
            'X-Goog-Maps-Solution-ID': 'gmp_mcp_codeassist_v1_aistudio',
          },
          body: JSON.stringify(body),
        });

        const payload = (await response.json()) as {
          error?: { status?: string; message?: string };
          suggestions?: Array<{
            placePrediction?: {
              placeId?: string;
              text?: { text?: string };
              structuredFormat?: {
                mainText?: { text?: string };
                secondaryText?: { text?: string };
              };
            };
          }>;
        };

        if (response.status === 429 || payload?.error?.status === 'RESOURCE_EXHAUSTED') {
          return res.status(429).json({
            quotaExceeded: true,
            error: payload?.error?.message || 'Limite de requisições do Google Places atingido.',
          });
        }

        if (response.ok) {
          const suggestions = (payload.suggestions || [])
            .map((s) => s.placePrediction)
            .filter((p): p is NonNullable<typeof p> => Boolean(p?.placeId))
            .map((p) => ({
              placeId: p.placeId!,
              mainText: p.structuredFormat?.mainText?.text || p.text?.text || '',
              secondaryText: p.structuredFormat?.secondaryText?.text || '',
              fullText: p.text?.text || p.structuredFormat?.mainText?.text || '',
            }));

          if (suggestions.length > 0) {
            return res.json({ suggestions });
          }
        }
      }

      // Fallback via Nominatim Brazil when Places API is unavailable or server key is restricted
      const osmSuggestions = await searchNominatimBrazil(trimmed, 6);
      return res.json({
        suggestions: osmSuggestions.map((s) => ({
          placeId: s.placeId,
          mainText: s.mainText,
          secondaryText: s.secondaryText,
          fullText: s.fullText,
          lat: s.lat,
          lng: s.lng,
        })),
      });
    } catch (err) {
      return res.status(500).json({
        error: sanitizeServerError(err, 'Erro ao buscar sugestões de endereço.'),
      });
    }
  });

  // Places API (New): Place Details by placeId (paired with Autocomplete sessionToken)
  // Docs: https://developers.google.com/maps/documentation/places/web-service/place-details?utm_campaign=gmp_mcp_codeassist_v1_aistudio
  app.post('/api/places/details', async (req, res) => {
    try {
      const apiKey = getMapsApiKey();
      if (!apiKey) {
        return res.status(503).json({ error: 'Detalhes do local indisponíveis no momento.' });
      }
      const { placeId, sessionToken } = req.body as { placeId?: string; sessionToken?: string };
      if (!placeId || typeof placeId !== 'string') {
        return res.status(400).json({ error: 'placeId é obrigatório.' });
      }

      const params = new URLSearchParams({
        languageCode: 'pt-BR',
        regionCode: 'BR',
      });
      if (sessionToken && typeof sessionToken === 'string') {
        params.set('sessionToken', sessionToken);
      }

      const url = `https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}?${params.toString()}`;
      const response = await fetch(url, {
        method: 'GET',
        headers: {
          'X-Goog-Api-Key': apiKey,
          'X-Goog-Maps-Solution-ID': 'gmp_mcp_codeassist_v1_aistudio',
          'X-Goog-FieldMask': 'id,displayName,formattedAddress,location',
        },
      });

      const payload = (await response.json()) as {
        error?: { status?: string; message?: string };
        id?: string;
        displayName?: { text?: string };
        formattedAddress?: string;
        location?: { latitude?: number; longitude?: number };
      };

      if (response.status === 429 || payload?.error?.status === 'RESOURCE_EXHAUSTED') {
        return res.status(429).json({
          quotaExceeded: true,
          error: payload?.error?.message || 'Limite de requisições do Google Places atingido.',
        });
      }

      if (
        !response.ok ||
        typeof payload.location?.latitude !== 'number' ||
        typeof payload.location?.longitude !== 'number'
      ) {
        return res.status(response.status || 404).json({
          error: sanitizeServerError(payload?.error?.message, 'Detalhes do local não encontrados.'),
        });
      }

      const displayName = payload.displayName?.text || '';
      const formattedAddress = payload.formattedAddress || displayName;

      return res.json({
        placeId: payload.id || placeId,
        displayName,
        formattedAddress:
          displayName && formattedAddress && !formattedAddress.toLowerCase().includes(displayName.toLowerCase())
            ? `${displayName} — ${formattedAddress}`
            : formattedAddress,
        lat: payload.location.latitude,
        lng: payload.location.longitude,
      });
    } catch (err) {
      return res.status(500).json({
        error: sanitizeServerError(err, 'Erro ao obter detalhes do local.'),
      });
    }
  });

  // Places API (New): Text Search by place name (e.g. "Shopee Hub Guarulhos", "CD Mercado Livre")
  // Docs: https://developers.google.com/maps/documentation/places/web-service/text-search?utm_campaign=gmp_mcp_codeassist_v1_aistudio
  app.post('/api/places/search', async (req, res) => {
    try {
      const apiKey = getMapsApiKey();
      const { query } = req.body as { query?: string };
      const trimmed = String(query || '').trim();
      if (trimmed.length < 2) {
        return res.json({ places: [] });
      }

      if (apiKey) {
        const response = await fetch('https://places.googleapis.com/v1/places:searchText', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Goog-Api-Key': apiKey,
            'X-Goog-Maps-Solution-ID': 'gmp_mcp_codeassist_v1_aistudio',
            'X-Goog-FieldMask': 'places.id,places.displayName,places.formattedAddress,places.location',
          },
          body: JSON.stringify({
            textQuery: trimmed,
            languageCode: 'pt-BR',
            regionCode: 'BR',
            maxResultCount: 6,
          }),
        });

        const payload = (await response.json()) as {
          error?: { status?: string; message?: string };
          places?: Array<{
            id?: string;
            displayName?: { text?: string };
            formattedAddress?: string;
            location?: { latitude?: number; longitude?: number };
          }>;
        };

        if (response.status === 429 || payload?.error?.status === 'RESOURCE_EXHAUSTED') {
          return res.status(429).json({
            quotaExceeded: true,
            error: payload?.error?.message || 'Limite de requisições do Google Places atingido.',
          });
        }

        if (response.ok) {
          const places = (payload.places || [])
            .filter(
              (p) =>
                typeof p.location?.latitude === 'number' && typeof p.location?.longitude === 'number'
            )
            .map((p) => {
              const displayName = p.displayName?.text || '';
              const formattedAddress = p.formattedAddress || displayName;
              return {
                placeId: p.id || '',
                displayName,
                formattedAddress,
                label:
                  displayName &&
                  formattedAddress &&
                  !formattedAddress.toLowerCase().includes(displayName.toLowerCase())
                    ? `${displayName} — ${formattedAddress}`
                    : formattedAddress,
                lat: p.location!.latitude!,
                lng: p.location!.longitude!,
              };
            });

          if (places.length > 0) {
            return res.json({ places });
          }
        }
      }

      // Fallback via Nominatim Brazil when Places API is unavailable or server key is restricted
      const osmPlaces = await searchNominatimBrazil(trimmed, 6);
      return res.json({
        places: osmPlaces.map((p) => ({
          placeId: p.placeId,
          displayName: p.displayName,
          formattedAddress: p.formattedAddress,
          label: p.label,
          lat: p.lat,
          lng: p.lng,
        })),
      });
    } catch (err) {
      return res.status(500).json({
        error: sanitizeServerError(err, 'Erro ao pesquisar local por nome.'),
      });
    }
  });

  app.post('/api/routes/optimize', async (req, res) => {
    try {
      const apiKey = getMapsApiKey();
      if (!apiKey) {
        return res.json({ fallbackLocal: true });
      }

      const { origin, destination, intermediates, optimizeWaypointOrder = true } = req.body as {
        origin: { lat: number; lng: number };
        destination: { lat: number; lng: number };
        intermediates?: Array<{ lat: number; lng: number }>;
        optimizeWaypointOrder?: boolean;
      };

      if (!origin || !destination) {
        return res.status(400).json({ error: 'Origem e destino são obrigatórios.' });
      }

      const safeIntermediates = Array.isArray(intermediates) ? intermediates.slice(0, 25) : [];
      const shouldOptimize = optimizeWaypointOrder && safeIntermediates.length >= 2;

      const requestBody: Record<string, unknown> = {
        origin: {
          location: { latLng: { latitude: origin.lat, longitude: origin.lng } },
        },
        destination: {
          location: { latLng: { latitude: destination.lat, longitude: destination.lng } },
        },
        travelMode: 'DRIVE',
        routingPreference: 'TRAFFIC_AWARE',
        languageCode: 'pt-BR',
        units: 'METRIC',
      };

      if (safeIntermediates.length > 0) {
        requestBody.intermediates = safeIntermediates.map((pt) => ({
          location: { latLng: { latitude: pt.lat, longitude: pt.lng } },
        }));
      }

      if (shouldOptimize) {
        requestBody.optimizeWaypointOrder = true;
      }

      const fieldMaskParts = [
        'routes.duration',
        'routes.distanceMeters',
        'routes.polyline.encodedPolyline',
        'routes.legs.duration',
        'routes.legs.distanceMeters',
        'routes.viewport',
      ];
      if (shouldOptimize) {
        fieldMaskParts.push('routes.optimizedIntermediateWaypointIndex');
      }

      const response = await fetch('https://routes.googleapis.com/directions/v2:computeRoutes', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Goog-Api-Key': apiKey,
          'X-Goog-Maps-Solution-ID': 'gmp_mcp_codeassist_v1_aistudio',
          'X-Goog-FieldMask': fieldMaskParts.join(','),
        },
        body: JSON.stringify(requestBody),
      });

      const payload = (await response.json()) as {
        error?: { status?: string; message?: string; code?: number };
        routes?: Array<{
          distanceMeters?: number;
          duration?: string;
          polyline?: { encodedPolyline?: string };
          optimizedIntermediateWaypointIndex?: number[];
          legs?: Array<{ distanceMeters?: number; duration?: string }>;
          viewport?: {
            low?: { latitude: number; longitude: number };
            high?: { latitude: number; longitude: number };
          };
        }>;
      };

      if (
        response.status === 429 ||
        payload?.error?.status === 'RESOURCE_EXHAUSTED'
      ) {
        return res.status(429).json({
          quotaExceeded: true,
          error: 'Limite de requisições da API de Rotas atingido.',
        });
      }

      if (!response.ok || !payload.routes?.length) {
        return res.json({ fallbackLocal: true });
      }

      return res.json({ route: payload.routes[0] });
    } catch {
      return res.json({ fallbackLocal: true });
    }
  });

  app.post('/api/scan-package', async (req, res) => {
    try {
      const { imageBase64, mimeType = 'image/jpeg' } = req.body as {
        imageBase64?: string;
        mimeType?: string;
      };

      if (!imageBase64) {
        return res.status(400).json({ error: 'Imagem da etiqueta é obrigatória.' });
      }

      const cleanBase64 = imageBase64.replace(/^data:[^;]+;base64,/, '');
      const ai = createGeminiClient();

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: {
          parts: [
            {
              inlineData: {
                mimeType,
                data: cleanBase64,
              },
            },
            {
              text:
                'Você é um leitor especialista em etiquetas térmicas de logística e e-commerce do Brasil (Shopee SPX Express, Mercado Livre / Mercado Envios, Correios SEDEX/PAC, Loggi, Amazon, Jadlog, Total Express). ' +
                'Analise a imagem da etiqueta com máxima atenção e extraia todos os dados do DESTINATÁRIO / RECEBEDOR (ignore o bloco de remetente):\n' +
                '1. orderNumber: Priorize o código principal de rastreio/pedido (ex: BR24..., SPX..., MLB..., LP..., AA123456789BR, número do Pedido/Order ID ou NF). Se houver código de parada/gaiola e código de rastreio, retorne o código de rastreio/pedido.\n' +
                '2. buyerName: Nome completo do destinatário/comprador exatamente como impresso no bloco "DESTINATÁRIO" / "RECEBEDOR" / "PARA:".\n' +
                '3. phone: Telefone ou celular/WhatsApp do destinatário (com DDD se visível, ex: 11999998888).\n' +
                '4. street: Apenas o logradouro (Rua, Avenida, Alameda, Travessa, Estrada) SEM o número e SEM o complemento.\n' +
                '5. number: Apenas o número do imóvel (ex: "242", "1500", "S/N"). Se estiver junto da rua (ex: "Rua X, 242"), separe o número aqui.\n' +
                '6. complement: Apartamento, Bloco, Torre, Casa, Condomínio, Sala, Fundos ou Ponto de Referência (ex: "Apto 82 Bloco B").\n' +
                '7. neighborhood: Bairro do destinatário.\n' +
                '8. city: Cidade e sigla do Estado (ex: "São Paulo - SP", "Guarulhos - SP", "Campinas - SP").\n' +
                '9. cep: CEP de 8 dígitos do destinatário (formato 00000-000).\n' +
                '10. platform: Identifique pela logomarca ou padrão do código ("Shopee", "Mercado Livre", "Loggi", "Amazon" ou "Outro").\n' +
                '11. notes: Qualquer instrução adicional de entrega, código de rota/AT/gaiola ou observação impressa na etiqueta.\n' +
                'Se algum campo realmente não estiver presente na imagem, retorne string vazia "".',
            },
          ],
        },
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              orderNumber: { type: Type.STRING, description: 'Código de rastreio ou número do pedido (ex: BR248910384920X)' },
              buyerName: { type: Type.STRING, description: 'Nome completo do destinatário/comprador' },
              phone: { type: Type.STRING, description: 'Telefone ou celular do destinatário se visível' },
              street: { type: Type.STRING, description: 'Nome da rua, avenida ou alameda sem o número' },
              number: { type: Type.STRING, description: 'Número do imóvel' },
              complement: { type: Type.STRING, description: 'Complemento como Apto, Bloco, Casa, Sala, Condomínio' },
              neighborhood: { type: Type.STRING, description: 'Bairro do destinatário' },
              city: { type: Type.STRING, description: 'Cidade e UF (ex: São Paulo - SP)' },
              cep: { type: Type.STRING, description: 'CEP de 8 dígitos formatado (00000-000)' },
              platform: { type: Type.STRING, description: 'Shopee, Mercado Livre, Loggi, Amazon ou Outro' },
              notes: { type: Type.STRING, description: 'Observações extras ou código de rota visíveis na etiqueta' },
            },
            required: [
              'orderNumber',
              'buyerName',
              'phone',
              'street',
              'number',
              'complement',
              'neighborhood',
              'city',
              'cep',
              'platform',
              'notes',
            ],
          },
        },
      });

      const parsed = safeParseModelJson<Record<string, unknown>>(response.text, {});

      // Clean and enrich via ViaCEP if the label had a valid 8-digit CEP and missing/partial street, neighborhood, or city
      const rawCep = typeof parsed.cep === 'string' ? parsed.cep.replace(/\D/g, '') : '';
      if (rawCep.length === 8) {
        parsed.cep = `${rawCep.slice(0, 5)}-${rawCep.slice(5)}`;
        const missingStreet = !parsed.street || String(parsed.street).trim().length < 2;
        const missingNeighborhood = !parsed.neighborhood || String(parsed.neighborhood).trim().length < 2;
        const missingCity = !parsed.city || String(parsed.city).trim().length < 2;
        if (missingStreet || missingNeighborhood || missingCity) {
          try {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 2000);
            const viaResp = await fetch(`https://viacep.com.br/ws/${rawCep}/json/`, {
              signal: controller.signal,
            });
            clearTimeout(timer);
            if (viaResp.ok) {
              const viaData = (await viaResp.json()) as {
                erro?: boolean;
                logradouro?: string;
                bairro?: string;
                localidade?: string;
                uf?: string;
              };
              if (!viaData.erro) {
                if (missingStreet && viaData.logradouro) parsed.street = viaData.logradouro.trim();
                if (missingNeighborhood && viaData.bairro) parsed.neighborhood = viaData.bairro.trim();
                if (missingCity && viaData.localidade) {
                  parsed.city = viaData.uf
                    ? `${viaData.localidade.trim()} - ${viaData.uf.trim()}`
                    : viaData.localidade.trim();
                }
              }
            }
          } catch {
            // Ignore ViaCEP timeout
          }
        }
      }

      return res.json({ data: parsed });
    } catch (err) {
      const raw = err instanceof Error ? err.message : '';
      const isKeyErr = raw === 'UNCONFIGURED_GEMINI_KEY' || isApiKeyErrorText(raw);
      return res.status(isKeyErr ? 503 : 500).json({
        scannerUnavailable: isKeyErr,
        error: isKeyErr
          ? 'Leitura automática por foto indisponível neste momento. Use a busca pelo código do pedido acima ou preencha os dados manualmente.'
          : sanitizeServerError(err, 'Erro ao ler etiqueta do pacote.'),
      });
    }
  });

  app.post('/api/vehicle/lookup', async (req, res) => {
    try {
      const { query } = req.body as { query?: string };
      if (!query || typeof query !== 'string' || query.trim().length < 2) {
        return res.status(400).json({ error: 'Informe o nome ou modelo do veículo.' });
      }

      const ai = createGeminiClient();
      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents:
          `Informe a ficha técnica média urbana no Brasil (padrão INMETRO PBEV) para o veículo: "${query.trim()}". ` +
          'Retorne o nome padronizado (marca, modelo e motorização), a capacidade do tanque em litros, o combustível padrão (gasolina, etanol, diesel ou gnv) e o consumo urbano médio em km/L para cada combustível suportado (retorne 0 quando o veículo não usa aquele combustível).',
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              fullName: { type: Type.STRING, description: 'Marca, modelo e versão padronizada no Brasil' },
              tankCapacityLiters: { type: Type.NUMBER, description: 'Capacidade do tanque em litros' },
              defaultFuel: { type: Type.STRING, description: 'gasolina, etanol, diesel ou gnv' },
              gasolinaKmL: { type: Type.NUMBER, description: 'Consumo urbano na gasolina (km/L), ou 0 se não aplicável' },
              etanolKmL: { type: Type.NUMBER, description: 'Consumo urbano no etanol (km/L), ou 0 se não aplicável' },
              dieselKmL: { type: Type.NUMBER, description: 'Consumo urbano no diesel (km/L), ou 0 se não aplicável' },
              gnvKmM3: { type: Type.NUMBER, description: 'Consumo urbano estimado no GNV (km/m³), ou 0 se não aplicável' },
            },
            required: ['fullName', 'tankCapacityLiters', 'defaultFuel'],
          },
        },
      });

      const parsed = safeParseModelJson<Record<string, unknown>>(response.text, {});
      return res.json({ data: parsed });
    } catch (err) {
      return res.status(500).json({
        error: sanitizeServerError(
          err,
          'Não foi possível consultar a ficha automática agora. Informe o consumo manualmente.'
        ),
      });
    }
  });

  app.post('/api/spx/extract-screenshots', async (req, res) => {
    try {
      const { imageBase64, mimeType = 'image/jpeg' } = req.body as {
        imageBase64?: string;
        mimeType?: string;
      };

      if (!imageBase64) {
        return res.status(400).json({ error: 'Imagem do print do app SPX é obrigatória.' });
      }

      const cleanBase64 = imageBase64.replace(/^data:[^;]+;base64,/, '');
      const ai = createGeminiClient();

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: {
          parts: [
            {
              inlineData: {
                mimeType,
                data: cleanBase64,
              },
            },
            {
              text:
                'Analise esta captura de tela (print) do aplicativo brasileiro "SPX Motorista Parceiro" (Shopee Express) ou tela de entregas Shopee/logística. ' +
                'A imagem pode mostrar 1 pedido em detalhe OU uma lista com vários pedidos/paradas. ' +
                'Extraia TODOS os pedidos visíveis na tela com máxima precisão: código SPX/rastreio (ex: BR268940120384A), nome completo do cliente/comprador/destinatário, telefone/celular/WhatsApp (se visível na tela ou discador; se estiver mascarado com asteriscos, retorne vazio), rua/logradouro, número do imóvel, complemento, bairro, cidade, CEP e observações. ' +
                'Nunca invente telefones ou nomes que não estejam claramente visíveis na imagem.',
            },
          ],
        },
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              orders: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    orderNumber: { type: Type.STRING, description: 'Código SPX / rastreio (ex: BR...)' },
                    buyerName: { type: Type.STRING, description: 'Nome completo do cliente/destinatário' },
                    phone: { type: Type.STRING, description: 'Telefone ou celular visível (sem mascaramento)' },
                    street: { type: Type.STRING, description: 'Nome da rua/avenida' },
                    number: { type: Type.STRING, description: 'Número do imóvel' },
                    complement: { type: Type.STRING, description: 'Complemento (apto, bloco, casa)' },
                    neighborhood: { type: Type.STRING, description: 'Bairro' },
                    city: { type: Type.STRING, description: 'Cidade/UF' },
                    cep: { type: Type.STRING, description: 'CEP' },
                    notes: { type: Type.STRING, description: 'Observação ou referência visível' },
                  },
                  required: ['buyerName'],
                },
              },
            },
            required: ['orders'],
          },
        },
      });

      const parsed = safeParseModelJson<{
        orders?: Array<Record<string, string>>;
      }>(response.text, { orders: [] });
      return res.json({ orders: Array.isArray(parsed.orders) ? parsed.orders : [] });
    } catch (err) {
      return res.status(500).json({
        error: sanitizeServerError(
          err,
          'Extração automática de print indisponível no momento. Use a importação por planilha, texto ou XML.'
        ),
      });
    }
  });

  // Zero-print contact extractor: PDF romaneios, delivery sheets, PDF labels, or raw documents
  app.post('/api/contacts/extract-document', async (req, res) => {
    try {
      const { fileBase64, mimeType = 'application/pdf', fileName = 'documento.pdf' } = req.body as {
        fileBase64?: string;
        mimeType?: string;
        fileName?: string;
      };

      if (!fileBase64) {
        return res.status(400).json({ error: 'Arquivo é obrigatório para extração.' });
      }

      const cleanBase64 = fileBase64.replace(/^data:[^;]+;base64,/, '');
      const ai = createGeminiClient();

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: {
          parts: [
            {
              inlineData: {
                mimeType,
                data: cleanBase64,
              },
            },
            {
              text:
                `Analise este documento brasileiro ("${fileName}") — pode ser um romaneio de entrega, lista de carregamento SPX/Shopee/Mercado Livre/Loggi, etiquetas em PDF, declaração de conteúdo ou relatório de pedidos. ` +
                'Extraia TODOS os clientes/pedidos encontrados no documento: código de rastreio/pedido (ex: BR..., SPX...), nome completo do comprador/destinatário, telefone/celular/WhatsApp (se estiver mascarado com asteriscos ****, retorne vazio), rua/logradouro, número, complemento, bairro, cidade, CEP e observações. ' +
                'Nunca invente nomes ou telefones que não estejam no documento.',
            },
          ],
        },
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              orders: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    orderNumber: { type: Type.STRING, description: 'Código de rastreio ou pedido (ex: BR...)' },
                    buyerName: { type: Type.STRING, description: 'Nome completo do cliente/destinatário' },
                    phone: { type: Type.STRING, description: 'Telefone ou celular com DDD (vazio se mascarado)' },
                    street: { type: Type.STRING, description: 'Rua/avenida' },
                    number: { type: Type.STRING, description: 'Número do imóvel' },
                    complement: { type: Type.STRING, description: 'Complemento' },
                    neighborhood: { type: Type.STRING, description: 'Bairro' },
                    city: { type: Type.STRING, description: 'Cidade/UF' },
                    cep: { type: Type.STRING, description: 'CEP' },
                    notes: { type: Type.STRING, description: 'Observações' },
                  },
                  required: ['buyerName'],
                },
              },
            },
            required: ['orders'],
          },
        },
      });

      const parsed = safeParseModelJson<{
        orders?: Array<Record<string, string>>;
      }>(response.text, { orders: [] });
      return res.json({ orders: Array.isArray(parsed.orders) ? parsed.orders : [] });
    } catch (err) {
      return res.status(500).json({
        error: sanitizeServerError(
          err,
          'Extração automática de PDF indisponível no momento. Importe a planilha XLSX/CSV ou cole o texto.'
        ),
      });
    }
  });

  // Zero-print smart text extractor: messy WhatsApp messages, copied portal dumps, or transcripts
  app.post('/api/contacts/extract-text', async (req, res) => {
    try {
      const { rawText } = req.body as { rawText?: string };
      const trimmed = String(rawText || '').trim();
      if (trimmed.length < 3) {
        return res.status(400).json({ error: 'Informe um texto para extrair contatos.' });
      }

      const ai = createGeminiClient();
      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents:
          'Extraia TODOS os clientes/destinatários presentes no texto abaixo (pode ser mensagem de WhatsApp de hub logístico, texto copiado do SPX/Shopee, tabela desformatada ou ditado de voz). ' +
          'Para cada cliente extraia: código SPX/pedido (ex: BR...), nome completo, telefone/WhatsApp com DDD (apenas números reais; se estiver oculto com **** retorne vazio), rua, número, complemento, bairro, cidade, CEP e observações. ' +
          'Nunca invente dados que não estejam no texto.\n\n' +
          `TEXTO:\n${trimmed.slice(0, 40000)}`,
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              orders: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    orderNumber: { type: Type.STRING },
                    buyerName: { type: Type.STRING },
                    phone: { type: Type.STRING },
                    street: { type: Type.STRING },
                    number: { type: Type.STRING },
                    complement: { type: Type.STRING },
                    neighborhood: { type: Type.STRING },
                    city: { type: Type.STRING },
                    cep: { type: Type.STRING },
                    notes: { type: Type.STRING },
                  },
                  required: ['buyerName'],
                },
              },
            },
            required: ['orders'],
          },
        },
      });

      const parsed = safeParseModelJson<{
        orders?: Array<Record<string, string>>;
      }>(response.text, { orders: [] });
      return res.json({ orders: Array.isArray(parsed.orders) ? parsed.orders : [] });
    } catch (err) {
      return res.status(500).json({
        error: sanitizeServerError(
          err,
          'Leitura inteligente indisponível no momento. Utilize o botão "Extrair Contatos (Rápido)" ou importe a planilha.'
        ),
      });
    }
  });

  if (!isProduction) {
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`RotaVoz server running at http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});

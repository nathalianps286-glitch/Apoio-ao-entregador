import * as XLSX from 'xlsx';

/**
 * Extract a valid Brazilian phone number (mobile or landline) from arbitrary cell text
 * (e.g., Shopee notes, address details, buyer info columns), rejecting CEPs, CPFs,
 * tracking codes (BR...), coordinates, and dates.
 */
export function extractBrazilianPhoneFromText(text: string): string {
  if (!text) return '';
  const str = String(text).trim();
  if (!str) return '';

  // Reject pure coordinates or tracking codes
  if (/^-?\d{1,3}[.,]\d{4,}$/.test(str)) return '';
  if (/^(br|spx|ml|amz|lg)\d{8,}/i.test(str)) return '';

  // Remove known non-phone patterns before scanning (CEP, dates, CPF/CNPJ, BR tracking)
  const sanitized = str
    .replace(/\b(?:br|spx)\d{8,}[a-z0-9]*\b/gi, ' ')
    .replace(/\bcep\s*:?\s*\d{5}-?\d{3}\b/gi, ' ')
    .replace(/\b\d{5}-\d{3}\b/g, ' ')
    .replace(/\b\d{2}\/\d{2}\/\d{2,4}\b/g, ' ')
    .replace(/\b\d{3}\.\d{3}\.\d{3}-\d{2}\b/g, ' ')
    .replace(/\b\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}\b/g, ' ');

  // Pattern 1: Explicit formatted or international Brazilian phone (with +55, parentheses, or separators)
  const formattedRegex =
    /(?:\+?55[\s.-]?)?(?:\(?0?([1-9][0-9])\)?[\s.-]?)(9[\s.-]?\d{4}[\s.-]?\d{4}|[2-8]\d{3}[\s.-]?\d{4})\b/g;

  let match: RegExpExecArray | null;
  while ((match = formattedRegex.exec(sanitized)) !== null) {
    const ddd = match[1];
    const localDigits = match[2].replace(/\D/g, '');
    if (isValidBrazilianDdd(ddd) && (localDigits.length === 8 || localDigits.length === 9)) {
      return `55${ddd}${localDigits}`;
    }
  }

  // Pattern 2: Standalone continuous digits (10, 11, 12 or 13 digits starting with 55)
  const standaloneTokens = sanitized.match(/\b\d{10,13}\b/g) || [];
  for (const token of standaloneTokens) {
    if (token.length === 13 && token.startsWith('55')) {
      const ddd = token.slice(2, 4);
      if (isValidBrazilianDdd(ddd) && token[4] === '9') return token;
    } else if (token.length === 12 && token.startsWith('55')) {
      const ddd = token.slice(2, 4);
      if (isValidBrazilianDdd(ddd) && /[2-8]/.test(token[4])) return token;
    } else if (token.length === 11) {
      const ddd = token.slice(0, 2);
      if (isValidBrazilianDdd(ddd) && token[2] === '9') return `55${token}`;
    } else if (token.length === 10) {
      const ddd = token.slice(0, 2);
      if (isValidBrazilianDdd(ddd) && /[2-8]/.test(token[2])) return `55${token}`;
    }
  }

  return '';
}

function isValidBrazilianDdd(ddd: string): boolean {
  const num = Number(ddd);
  if (!Number.isInteger(num)) return false;
  // Valid Brazilian DDDs are 11–99 excluding unused tens like 20, 23, 25, 26, 29, 30, 36, 39, 40, 50, 52, 56-59, 60, 70, 72, 76, 78, 80, 90
  const invalid = new Set([
    20, 23, 25, 26, 29, 30, 36, 39, 40, 50, 52, 56, 57, 58, 59, 60, 70, 72, 76, 78, 80, 90,
  ]);
  return num >= 11 && num <= 99 && !invalid.has(num);
}

/**
 * Scan every cell in a row (skipping the tracking/order number itself) to discover hidden
 * phone numbers embedded in Shopee notes, receiver details, or unmapped columns.
 */
export function scanRowForPhone(row: string[], skipColIndices: number[] = []): string {
  const skip = new Set(skipColIndices);
  for (let i = 0; i < row.length; i++) {
    if (skip.has(i)) continue;
    const found = extractBrazilianPhoneFromText(row[i]);
    if (found) return found;
  }
  return '';
}

/**
 * Deeply scan ALL sheets of a Shopee Excel/CSV workbook to map any found phone number
 * to order tracking codes (BR.../SPX...) or buyer names across tabs.
 */
export function extractContactsAcrossSheets(
  sheets: Array<{ dataRows: string[][] }>
): {
  byOrder: Record<string, string>;
  byName: Record<string, string>;
  nameByOrder: Record<string, string>;
  orderByName: Record<string, string>;
  totalPhonesFound: number;
} {
  const byOrder: Record<string, string> = {};
  const byName: Record<string, string> = {};
  const nameByOrder: Record<string, string> = {};
  const orderByName: Record<string, string> = {};
  let totalPhonesFound = 0;

  for (const sheet of sheets) {
    for (const row of sheet.dataRows) {
      let rowPhone = '';
      let phoneCol = -1;
      for (let i = 0; i < row.length; i++) {
        const p = extractBrazilianPhoneFromText(row[i]);
        if (p) {
          rowPhone = p;
          phoneCol = i;
          break;
        }
      }
      if (rowPhone) totalPhonesFound++;

      const rowOrders: string[] = [];
      let rowBuyerName = '';

      for (let i = 0; i < row.length; i++) {
        if (i === phoneCol) continue;
        const cell = String(row[i] || '').trim();
        if (!cell) continue;

        const orderMatches = cell.match(/\b(?:BR|SPX|MLB|LP)[A-Z0-9]{5,20}\b/gi);
        if (orderMatches) {
          for (const om of orderMatches) {
            rowOrders.push(om.toUpperCase());
            if (rowPhone) {
              byOrder[om.toLowerCase()] = rowPhone;
            }
          }
        } else if (
          !rowBuyerName &&
          cell.length >= 3 &&
          cell.length <= 60 &&
          /^[A-Za-zÀ-ÿ\s.'-]+$/.test(cell) &&
          !/\b(rua|avenida|av|alameda|travessa|bairro|centro|brasil|shopee|entregue|pendente|em rota|spx|total|status|endereco|destination)\b/i.test(
            cell
          )
        ) {
          rowBuyerName = cell;
          if (rowPhone) {
            byName[cell.toLowerCase()] = rowPhone;
          }
        }
      }

      if (rowBuyerName && rowOrders.length > 0) {
        for (const ord of rowOrders) {
          nameByOrder[ord.toLowerCase()] = rowBuyerName;
        }
        orderByName[rowBuyerName.toLowerCase()] = rowOrders[0];
      }
    }
  }

  return { byOrder, byName, nameByOrder, orderByName, totalPhonesFound };
}

/**
 * Standalone deep extractor for any Shopee .xlsx / .xls / .csv contact or route file.
 */
export async function deepExtractContactsFromFile(
  file: File
): Promise<{
  entries: Array<{ key: string; phone: string }>;
  byOrder: Record<string, string>;
  byName: Record<string, string>;
}> {
  const buffer = await file.arrayBuffer();
  const workbook = XLSX.read(buffer, { type: 'array', raw: false });
  const sheets = workbook.SheetNames.map((name) => {
    const sheet = workbook.Sheets[name];
    const matrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
      header: 1,
      defval: '',
      raw: false,
      blankrows: false,
    });
    return {
      dataRows: matrix.map((r) =>
        Array.isArray(r) ? r.map((c) => String(c ?? '').trim()) : []
      ),
    };
  });

  const { byOrder, byName } = extractContactsAcrossSheets(sheets);
  const entries: Array<{ key: string; phone: string }> = [
    ...Object.entries(byOrder).map(([key, phone]) => ({ key, phone })),
    ...Object.entries(byName).map(([key, phone]) => ({ key, phone })),
  ];
  return { entries, byOrder, byName };
}

/**
 * Ready-to-run JavaScript snippet for browser DevTools Console on an authenticated
 * Shopee SPX / Seller web page to extract visible order IDs, buyer names, and phones
 * in "Pedido ; Telefone" format ready to paste into RotaVoz.
 */
export const SHOPEE_CONSOLE_EXTRACTOR_SCRIPT = `(() => {
  const phoneRe = /(?:\\+?55[\\s.-]?)?(?:\\(?0?([1-9][0-9])\\)?[\\s.-]?)(9[\\s.-]?\\d{4}[\\s.-]?\\d{4}|[2-8]\\d{3}[\\s.-]?\\d{4})\\b/;
  const orderRe = /\\b(?:BR|SPX)[A-Z0-9]{8,20}\\b/i;
  const addrRe = /\\b(rua|r\\.|av\\.|avenida|alameda|al\\.|travessa|estrada|rodovia|praca|praça|largo|servidao|servidão)\\b.{3,120}/i;
  const rows = Array.from(document.querySelectorAll('tr, [role="row"], .order-item, .task-item, .waybill-item, li, article, div'));
  const found = new Map();
  for (const el of rows) {
    const txt = (el.innerText || '').trim();
    if (!txt || txt.length > 800) continue;
    const oMatch = txt.match(orderRe);
    const pMatch = txt.match(phoneRe);
    const aMatch = txt.match(addrRe);
    if (!oMatch && !pMatch && !aMatch) continue;
    const lines = txt.split(/\\n|\\t/).map(s => s.trim()).filter(Boolean);
    const buyer = lines.find(s => s.length >= 4 && s.length <= 55 && /^[A-Za-zÀ-ÿ\\s.'-]+$/.test(s) && !/^(rua|r\\.|av|avenida|alameda|centro|brasil|shopee|spx|status|entregue|pendente|destinatario|comprador)/i.test(s)) || '';
    const phone = pMatch ? (pMatch[1] + pMatch[2].replace(/\\D/g, '')) : '';
    const address = aMatch ? aMatch[0].replace(/\\s+/g, ' ').trim() : '';
    const order = oMatch ? oMatch[0].toUpperCase() : '';
    const key = order || (buyer + '|' + address);
    if (!key || (!buyer && !phone && !address)) continue;
    if (!found.has(key)) found.set(key, { order, buyer, phone, address });
  }
  const items = Array.from(found.values());
  if (!items.length) {
    console.warn('[RotaVoz] Nenhum pedido/comprador/endereço encontrado nesta tela.');
    return;
  }
  const header = 'SPX TN;Buyer Name;Buyer Phone;Destination Address';
  const linesOut = items.map(i => [i.order, i.buyer, i.phone, i.address].map(v => String(v || '').replace(/;/g, ',')).join(';'));
  const csv = [header, ...linesOut].join('\\n');
  const blob = new Blob(['\\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'shopee_compradores_enderecos_rotavoz.csv';
  a.click();
  URL.revokeObjectURL(url);
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(csv).catch(() => {});
  }
  console.log('[RotaVoz] ' + items.length + ' pedidos baixados (Nome + Endereço + Telefone)!');
})();`;

/* --------------------------------------------------------------------------
 * Pure TypeScript PKZIP Builder (Store mode, IEEE CRC32) for Chrome Extension
 * -------------------------------------------------------------------------- */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function createZipBlob(files: Array<{ name: string; content: string }>): Blob {
  const encoder = new TextEncoder();
  const localChunks: Uint8Array[] = [];
  const centralChunks: Uint8Array[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBytes = encoder.encode(file.name);
    const dataBytes = encoder.encode(file.content);
    const crc = crc32(dataBytes);

    // Local File Header (30 bytes + name)
    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true); // UTF-8
    lv.setUint16(8, 0, true); // Store (no compression)
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, dataBytes.length, true);
    lv.setUint32(22, dataBytes.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    localHeader.set(nameBytes, 30);

    localChunks.push(localHeader, dataBytes);

    // Central Directory Header (46 bytes + name)
    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, dataBytes.length, true);
    cv.setUint32(24, dataBytes.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    centralHeader.set(nameBytes, 46);

    centralChunks.push(centralHeader);
    offset += localHeader.length + dataBytes.length;
  }

  const centralSize = centralChunks.reduce((sum, c) => sum + c.length, 0);
  const endRecord = new Uint8Array(22);
  const ev = new DataView(endRecord.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const blobParts: BlobPart[] = [
    ...localChunks.map((u) => new Uint8Array(u)),
    ...centralChunks.map((u) => new Uint8Array(u)),
    new Uint8Array(endRecord),
  ];
  return new Blob(blobParts, { type: 'application/zip' });
}

/**
 * Generate and download a ready-to-install Chrome Manifest V3 extension ZIP
 * that extracts visible Shopee SPX / Seller orders, buyer names, addresses, and phone numbers
 * for direct import into RotaVoz.
 */
export function downloadShopeeChromeExtensionZip() {
  const manifestJson = JSON.stringify(
    {
      manifest_version: 3,
      name: 'RotaVoz — Extrator Shopee (Comprador, Endereço e Contato)',
      version: '1.1.0',
      description:
        'Extrai código do pedido (SPX TN / BR...), nome do comprador, endereço e telefone visíveis na página da Shopee para importar no RotaVoz.',
      permissions: ['activeTab', 'scripting'],
      action: {
        default_popup: 'popup.html',
        default_title: 'Extrair compradores, endereços e contatos',
      },
    },
    null,
    2
  );

  const popupHtml = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8" />
  <title>RotaVoz Extrator</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; width: 370px; margin: 0; padding: 14px; background: #f8fafc; color: #0f172a; }
    h1 { font-size: 14px; margin: 0 0 6px; }
    p { font-size: 12px; color: #475569; margin: 0 0 12px; line-height: 1.4; }
    button { width: 100%; padding: 10px 12px; border: 0; border-radius: 8px; font-weight: 700; font-size: 12px; cursor: pointer; margin-bottom: 8px; }
    .primary { background: #2563eb; color: #fff; }
    .secondary { background: #059669; color: #fff; }
    .outline { background: #fff; color: #0f172a; border: 1px solid #cbd5e1; }
    textarea { width: 100%; box-sizing: border-box; height: 130px; font-family: monospace; font-size: 11px; padding: 8px; border-radius: 8px; border: 1px solid #cbd5e1; margin-bottom: 8px; }
    #status { font-size: 11px; font-weight: 600; color: #0f766e; min-height: 16px; margin-bottom: 8px; }
  </style>
</head>
<body>
  <h1>RotaVoz · Extrator Shopee</h1>
  <p>Captura <strong>Pedido, Nome do Comprador, Endereço e Telefone</strong> visíveis na tela da Shopee / SPX para baixar em planilha pronta ou colar no RotaVoz.</p>
  <button id="scanBtn" class="primary">1. Capturar Pedidos desta Página</button>
  <div id="status"></div>
  <textarea id="output" placeholder="SPX TN ; Comprador ; Telefone ; Endereço"></textarea>
  <button id="csvBtn" class="secondary">2. Baixar Planilha CSV (Nome + Endereço + Telefone)</button>
  <button id="copyBtn" class="outline">Copiar Lista para Colar no RotaVoz</button>
  <script src="popup.js"></script>
</body>
</html>`;

  const popupJs = `const scanBtn = document.getElementById('scanBtn');
const copyBtn = document.getElementById('copyBtn');
const csvBtn = document.getElementById('csvBtn');
const outputEl = document.getElementById('output');
const statusEl = document.getElementById('status');

let lastItems = [];

function extractFromActiveDom() {
  const phoneRe = /(?:\\+?55[\\s.-]?)?(?:\\(?0?([1-9][0-9])\\)?[\\s.-]?)(9[\\s.-]?\\d{4}[\\s.-]?\\d{4}|[2-8]\\d{3}[\\s.-]?\\d{4})\\b/;
  const orderRe = /\\b(?:BR|SPX)[A-Z0-9]{8,20}\\b/i;
  const addrRe = /\\b(rua|r\\.|av\\.|avenida|alameda|al\\.|travessa|estrada|rodovia|praca|praça|largo|servidao|servidão)\\b.{3,130}/i;
  const nodes = Array.from(document.querySelectorAll('tr, [role="row"], li, article, section, div'));
  const results = new Map();

  for (const el of nodes) {
    const txt = (el.innerText || '').trim();
    if (!txt || txt.length > 800) continue;

    const oMatch = txt.match(orderRe);
    const pMatch = txt.match(phoneRe);
    const aMatch = txt.match(addrRe);
    if (!oMatch && !pMatch && !aMatch) continue;

    const phone = pMatch ? (pMatch[1] + pMatch[2].replace(/\\D/g, '')) : '';
    const order = oMatch ? oMatch[0].toUpperCase() : '';
    const address = aMatch ? aMatch[0].replace(/\\s+/g, ' ').trim() : '';

    const lines = txt.split(/\\n|\\t/).map((s) => s.trim()).filter(Boolean);
    const buyer = lines.find(
      (s) =>
        s.length >= 4 &&
        s.length <= 55 &&
        /^[A-Za-zÀ-ÿ\\s.'-]+$/.test(s) &&
        !/^(rua|r\\.|avenida|av|alameda|centro|brasil|shopee|spx|status|entregue|pendente|destinatario|comprador)/i.test(s)
    ) || '';

    const key = order || (buyer + '|' + address);
    if (!key || (!buyer && !phone && !address)) continue;

    if (!results.has(key)) {
      results.set(key, { order, buyer, phone, address });
    }
  }
  return Array.from(results.values());
}

scanBtn.addEventListener('click', async () => {
  statusEl.textContent = 'Lendo compradores, endereços e contatos...';
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !tab.id) throw new Error('Nenhuma aba ativa.');
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: extractFromActiveDom,
    });
    lastItems = Array.isArray(result) ? result : [];
    if (lastItems.length === 0) {
      statusEl.textContent = 'Nenhum pedido/endereço visível nesta tela.';
      outputEl.value = '';
      return;
    }
    outputEl.value = lastItems
      .map((item) => [item.order, item.buyer, item.phone, item.address].join(' ; '))
      .join('\\n');
    const withPhone = lastItems.filter((i) => i.phone).length;
    statusEl.textContent = lastItems.length + ' pedidos capturados (' + withPhone + ' com telefone)!';
  } catch (err) {
    statusEl.textContent = 'Erro ao ler página: ' + (err && err.message ? err.message : String(err));
  }
});

copyBtn.addEventListener('click', async () => {
  if (!outputEl.value.trim()) return;
  await navigator.clipboard.writeText(outputEl.value);
  statusEl.textContent = 'Copiado! Cole na aba Importar do RotaVoz.';
});

csvBtn.addEventListener('click', () => {
  if (!lastItems.length && !outputEl.value.trim()) return;
  const rows = lastItems.length
    ? lastItems.map((i) =>
        [i.order, i.buyer, i.phone, i.address]
          .map((v) => '"' + String(v || '').replace(/"/g, '""') + '"')
          .join(';')
      )
    : outputEl.value.split('\\n').map((l) => l.replace(/\\s*;\\s*/g, ';'));
  const lines = ['SPX TN;Buyer Name;Buyer Phone;Destination Address', ...rows];
  const blob = new Blob(['\\uFEFF' + lines.join('\\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'shopee_compradores_enderecos_rotavoz.csv';
  a.click();
  URL.revokeObjectURL(url);
  statusEl.textContent = 'Planilha baixada com Nome do Comprador + Endereço!';
});
`;

  const readmeTxt = `EXTENSÃO CHROME — ROTAVOZ EXTRATOR SHOPEE (COMPRADOR + ENDEREÇO + CONTATO)
==========================================================================

COMO INSTALAR NO GOOGLE CHROME (EM 1 MINUTO):
1. Extraia este arquivo ZIP em uma pasta no seu computador.
2. Abra o Google Chrome e digite na barra de endereço: chrome://extensions
3. Ative a opção "Modo do desenvolvedor" (canto superior direito).
4. Clique em "Carregar sem compactação" e selecione a pasta extraída.
5. Fixe a extensão "RotaVoz — Extrator Shopee" na barra do navegador.

COMO USAR:
1. Abra a tela da Shopee / SPX onde os pedidos, nomes dos compradores e endereços aparecem.
2. Clique no ícone da extensão e depois em "1. Capturar Pedidos desta Página".
3. Clique em "2. Baixar Planilha CSV (Nome + Endereço + Telefone)".
4. Suba o arquivo baixado direto na aba "Importar" do RotaVoz!

OBSERVAÇÃO SOBRE PRIVACIDADE (LGPD):
A extensão lê apenas os dados que já estão visíveis e desmascarados na sua sessão autenticada. Caso a Shopee oculte o número no servidor (ex: 11 9****-1234 ou botão de ligação por proxy), nenhuma extensão pode revelar o número oculto.
`;

  const zipBlob = createZipBlob([
    { name: 'manifest.json', content: manifestJson },
    { name: 'popup.html', content: popupHtml },
    { name: 'popup.js', content: popupJs },
    { name: 'LEIA-ME.txt', content: readmeTxt },
  ]);

  const url = URL.createObjectURL(zipBlob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'extensao-rotavoz-shopee.zip';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

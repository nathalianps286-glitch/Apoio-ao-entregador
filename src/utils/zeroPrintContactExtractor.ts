import * as XLSX from 'xlsx';
import { cleanPhone } from './spreadsheetParser';
import { extractBrazilianPhoneFromText } from './shopeeContactExtractor';
import { parseSpxPartnerText, SpxExtractedOrder } from './spxPartnerBridge';

function emptyOrder(): SpxExtractedOrder {
  return {
    orderNumber: '',
    buyerName: '',
    phone: '',
    street: '',
    number: '',
    complement: '',
    neighborhood: '',
    city: '',
    cep: '',
    notes: '',
  };
}

/**
 * Extracts buyer name, phone, full address, and optional SPX/BR code directly from
 * Brazilian NF-e / DANFE XML files (supports single or concatenated XML files).
 */
export function extractContactsFromXmlNfe(xmlText: string): SpxExtractedOrder[] {
  const results: SpxExtractedOrder[] = [];
  if (!xmlText.trim()) return results;

  const getTag = (block: string, tag: string): string => {
    const m = block.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i'));
    return m ? m[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').trim() : '';
  };

  // Match each <infNFe>...</infNFe> or fall back to whole text
  const nfeBlocks = xmlText.match(/<infNFe\b[\s\S]*?<\/infNFe>/gi) || [xmlText];

  for (const block of nfeBlocks) {
    const destMatch = block.match(/<dest\b[^>]*>[\s\S]*?<\/dest>/i);
    if (!destMatch) continue;
    const dest = destMatch[0];

    const buyerName = getTag(dest, 'xNome');
    const rawFone = getTag(dest, 'fone');
    const phone = cleanPhone(rawFone) || extractBrazilianPhoneFromText(rawFone);
    const street = getTag(dest, 'xLgr');
    const number = getTag(dest, 'nro');
    const complement = getTag(dest, 'xCpl');
    const neighborhood = getTag(dest, 'xBairro');
    const city = [getTag(dest, 'xMun'), getTag(dest, 'UF')].filter(Boolean).join('/');
    const cepRaw = getTag(dest, 'CEP').replace(/\D/g, '');
    const cep = cepRaw.length === 8 ? `${cepRaw.slice(0, 5)}-${cepRaw.slice(5)}` : cepRaw;

    // Look for BR/SPX tracking code in infCpl / infAdic / whole NFe
    const trackMatch = block.match(/\b(?:BR|SPX)\d{6,}[A-Z0-9]*\b/i);
    const orderNumber = trackMatch ? trackMatch[0].toUpperCase() : getTag(block, 'nNF');

    if (buyerName || phone || street) {
      results.push({
        orderNumber,
        buyerName,
        phone,
        street,
        number,
        complement,
        neighborhood,
        city,
        cep,
        notes: 'Extraído de NF-e XML',
      });
    }
  }

  return results;
}

/**
 * Extracts contacts directly from standard vCard (.vcf) files.
 */
export function extractContactsFromVcf(vcfText: string): SpxExtractedOrder[] {
  const results: SpxExtractedOrder[] = [];
  const cards = vcfText.split(/BEGIN:VCARD/i).slice(1);

  for (const card of cards) {
    const fnMatch = card.match(/^FN(?:;[^:]*)?:(.+)$/im);
    const telMatch = card.match(/^TEL(?:;[^:]*)?:(.+)$/im);
    const noteMatch = card.match(/^NOTE(?:;[^:]*)?:(.+)$/im);

    const buyerName = (fnMatch?.[1] || '').replace(/^SPX\s*-\s*/i, '').trim();
    const rawPhone = (telMatch?.[1] || '').trim();
    const phone = cleanPhone(rawPhone) || extractBrazilianPhoneFromText(rawPhone);
    const note = (noteMatch?.[1] || '').trim();
    const trackMatch = `${buyerName} ${note}`.match(/\b(?:BR|SPX)\d{6,}[A-Z0-9]*\b/i);

    if (buyerName || phone) {
      results.push({
        ...emptyOrder(),
        orderNumber: trackMatch ? trackMatch[0].toUpperCase() : '',
        buyerName,
        phone,
        notes: note,
      });
    }
  }

  return results;
}

/**
 * Extracts buyer names, phone numbers, SPX codes, and addresses across ALL sheets
 * of an Excel (.xlsx/.xls) or CSV/TSV file without needing screenshots.
 */
export function extractContactsFromSpreadsheetBuffer(
  buffer: ArrayBuffer,
  fileName: string
): SpxExtractedOrder[] {
  const wb = XLSX.read(buffer, { type: 'array', raw: false });
  const results: SpxExtractedOrder[] = [];
  const seenKeys = new Set<string>();

  for (const sheetName of wb.SheetNames) {
    const ws = wb.Sheets[sheetName];
    if (!ws) continue;
    const rows = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: '' });
    if (rows.length < 2) continue;

    // Locate header row (first row with >= 2 non-empty cells containing recognizable header words)
    let headerIdx = 0;
    for (let r = 0; r < Math.min(rows.length, 10); r++) {
      const joined = rows[r]
        .map((c) => String(c || '').toLowerCase())
        .join(' ');
      if (/(nome|cliente|comprador|destinat|telefone|celular|fone|whatsapp|pedido|rastreio|spx|endere)/.test(joined)) {
        headerIdx = r;
        break;
      }
    }

    const headers = (rows[headerIdx] || []).map((c) =>
      String(c || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .trim()
    );

    const findCol = (re: RegExp) => headers.findIndex((h) => re.test(h));
    const colOrder = findCol(/pedido|rastreio|tracking|spx|codigo|cod\b|id\s*cliente|order|waybill|awb|tn/);
    const colName = headers.findIndex(
      (h, idx) =>
        idx !== colOrder &&
        /nome|comprador|destinatario|cliente|recebedor|buyer|recipient|consignee/.test(h) &&
        !/codigo|\bcod\b|\bid\b|pedido|rastreio|telefone|celular|whatsapp|endereco/.test(h)
    );
    const colPhone = findCol(/telefone|celular|whatsapp|fone|contato|phone|mobile|tel/);
    const colStreet = findCol(/endereco|logradouro|rua|destino|address|street/);
    const colNumber = findCol(/^n[º°o]?$|numero|number/);
    const colNeighborhood = findCol(/bairro|neighborhood|district/);
    const colCity = findCol(/cidade|municipio|city/);
    const colCep = findCol(/cep|postal|zip/);

    for (let r = headerIdx + 1; r < rows.length; r++) {
      const row = rows[r];
      if (!row || row.every((c) => !String(c || '').trim())) continue;

      const cell = (idx: number) => (idx >= 0 ? String(row[idx] || '').trim() : '');

      let orderNumber = cell(colOrder);
      let buyerName = cell(colName);
      let phone = cleanPhone(cell(colPhone)) || extractBrazilianPhoneFromText(cell(colPhone));
      const street = cell(colStreet);
      const number = cell(colNumber);
      const neighborhood = cell(colNeighborhood);
      const city = cell(colCity);
      const cep = cell(colCep);

      // Scan entire row if header wasn't explicit
      for (const rawCell of row) {
        const s = String(rawCell || '').trim();
        if (!s) continue;
        if (!orderNumber) {
          const tm = s.match(/\b(?:BR|SPX)\d{6,}[A-Z0-9]*\b/i);
          if (tm) orderNumber = tm[0].toUpperCase();
        }
        if (!phone) {
          const stripped = s.replace(/\b(?:BR|SPX)\d{6,}[A-Z0-9]*\b/gi, ' ');
          const ph = extractBrazilianPhoneFromText(stripped);
          if (ph) phone = ph;
        }
      }

      if (!buyerName && !phone && !orderNumber) continue;
      const dedupKey = `${orderNumber.toUpperCase()}|${phone}|${buyerName.toLowerCase()}`;
      if (seenKeys.has(dedupKey)) continue;
      seenKeys.add(dedupKey);

      results.push({
        orderNumber: orderNumber.toUpperCase(),
        buyerName,
        phone,
        street,
        number,
        complement: '',
        neighborhood,
        city,
        cep,
        notes: `Planilha: ${fileName}`,
      });
    }
  }

  return results;
}

/**
 * Strips HTML tags (if pasting or uploading an HTML page) and extracts contacts cleanly.
 */
export function extractContactsFromPlainOrHtml(rawText: string): SpxExtractedOrder[] {
  const looksHtml = /<(?:html|body|div|table|tr|td|span|p)\b/i.test(rawText);
  const cleaned = looksHtml
    ? rawText
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<(?:br|\/p|\/div|\/tr|\/li|\/h[1-6])[^>]*>/gi, '\n')
        .replace(/<\/td>/gi, ' ; ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/gi, ' ')
        .replace(/&amp;/gi, '&')
        .replace(/[ \t]+/g, ' ')
    : rawText;

  return parseSpxPartnerText(cleaned);
}

const PT_SPOKEN_DIGITS: Record<string, string> = {
  zero: '0',
  um: '1',
  uma: '1',
  dois: '2',
  duas: '2',
  tres: '3',
  três: '3',
  quatro: '4',
  cinco: '5',
  seis: '6',
  meia: '6',
  sete: '7',
  oito: '8',
  nove: '9',
};

/**
 * Parses hands-free Brazilian Portuguese voice dictation into a buyer contact.
 * Examples:
 *  - "Ana Paula Silva 11 98765 4321"
 *  - "Cliente Carlos Eduardo telefone onze nove nove oito oito sete sete seis seis"
 *  - "Pedido BR 268940120384A Juliana Mendes 11 98877-6655"
 */
export function parseSpokenContact(transcript: string): SpxExtractedOrder | null {
  const raw = transcript.trim();
  if (!raw) return null;

  // Convert standalone Portuguese number words to digits so speech-to-text works reliably
  const normalizedWords = raw
    .split(/\s+/)
    .map((w) => {
      const lower = w.toLowerCase().replace(/[.,;:!?]/g, '');
      return PT_SPOKEN_DIGITS[lower] !== undefined ? PT_SPOKEN_DIGITS[lower] : w;
    })
    .join(' ');

  // Extract optional BR/SPX code (handles spaces spoken inside "BR 268940...")
  let working = normalizedWords;
  let orderNumber = '';
  const brMatch = working.match(/\b(BR|SPX)\s*([0-9][0-9\s]{5,18}[A-Z0-9]?)\b/i);
  if (brMatch) {
    orderNumber = `${brMatch[1].toUpperCase()}${brMatch[2].replace(/\s+/g, '').toUpperCase()}`;
    working = working.replace(brMatch[0], ' ');
  }

  // Collapse adjacent single/grouped digits into a continuous phone candidate
  const digitChunks = working.match(/(?:\+?\d[\d\s\-().]{7,18}\d)/g) || [];
  let phone = '';
  let matchedPhoneChunk = '';
  for (const chunk of digitChunks) {
    const compact = chunk.replace(/\D/g, '');
    const ph = extractBrazilianPhoneFromText(compact) || cleanPhone(compact);
    if (ph && ph.length >= 10) {
      phone = ph;
      matchedPhoneChunk = chunk;
      break;
    }
  }

  if (matchedPhoneChunk) {
    working = working.replace(matchedPhoneChunk, ' ');
  }

  // Clean filler words to leave the customer's name
  const buyerName = working
    .replace(
      /\b(pedido|codigo|código|rastreio|spx|cliente|comprador|destinatario|destinatário|nome|telefone|celular|whatsapp|zap|numero|número|contato|ddd|ligar|para)\b/gi,
      ' '
    )
    .replace(/[,;:\-–—]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Title-case name nicely if all lowercase
  const formattedName = buyerName
    ? buyerName
        .split(' ')
        .map((w) => (w.length > 2 ? w[0].toUpperCase() + w.slice(1) : w))
        .join(' ')
    : '';

  if (!formattedName && !phone && !orderNumber) {
    return null;
  }

  return {
    ...emptyOrder(),
    orderNumber,
    buyerName: formattedName || 'Cliente Ditado',
    phone,
    notes: 'Capturado por voz (sem print)',
  };
}

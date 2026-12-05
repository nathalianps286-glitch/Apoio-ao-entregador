import { DeliveryPackage } from '../types/logistics';
import { cleanPhone } from './spreadsheetParser';
import { extractBrazilianPhoneFromText } from './shopeeContactExtractor';

export interface SpxExtractedOrder {
  orderNumber: string;
  buyerName: string;
  phone: string;
  street: string;
  number: string;
  complement: string;
  neighborhood: string;
  city: string;
  cep: string;
  notes: string;
}

function normKey(s: string): string {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]/g, '');
}

function isGenericBuyerName(name: string): boolean {
  const n = normKey(name);
  return (
    !n ||
    n === 'cliente' ||
    n === 'comprador' ||
    n === 'destinatario' ||
    /^cliente\d+$/.test(n) ||
    /^comprador\d+$/.test(n)
  );
}

/**
 * Parses text copied or shared directly from the "SPX Motorista Parceiro" mobile app,
 * WhatsApp dispatch messages, or multi-order clipboard dumps.
 */
export function parseSpxPartnerText(rawText: string): SpxExtractedOrder[] {
  const cleaned = rawText.replace(/\r\n/g, '\n').trim();
  if (!cleaned) return [];

  const results: SpxExtractedOrder[] = [];

  // Strategy 1: Tabular / delimited single-line rows (e.g. BR... ; Nome ; Telefone ; Endereço)
  const lines = cleaned
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  const looksDelimited =
    lines.length > 0 &&
    lines.filter((l) => /[;|\t]/.test(l)).length >= Math.ceil(lines.length * 0.5);

  if (looksDelimited) {
    for (const line of lines) {
      const parts = line
        .split(/[;|\t]/)
        .map((p) => p.trim())
        .filter(Boolean);
      if (parts.length < 2) continue;

      let orderNumber = '';
      let phone = '';
      let buyerName = '';
      let street = '';
      let number = '';

      for (const part of parts) {
        if (!orderNumber && /\b(?:BR|SPX)\d{6,}[A-Z0-9]*\b/i.test(part)) {
          const m = part.match(/\b(?:BR|SPX)\d{6,}[A-Z0-9]*\b/i);
          if (m) {
            orderNumber = m[0].toUpperCase();
            continue;
          }
        }
        const ph = extractBrazilianPhoneFromText(part);
        if (!phone && ph) {
          phone = ph;
          continue;
        }
        if (
          !street &&
          /\b(rua|r\.|av\.|avenida|alameda|travessa|estrada|rodovia|praca|praça|largo)\b/i.test(
            part
          )
        ) {
          const mAddr = part.match(/^(.+?)[,\s]+(?:n[º°.]?\s*)?(\d{1,5}[A-Za-z]?)\b(.*)$/i);
          if (mAddr) {
            street = mAddr[1].trim();
            number = mAddr[2].trim();
          } else {
            street = part;
          }
          continue;
        }
        if (!buyerName && part.length >= 3 && !/^\d+$/.test(part)) {
          buyerName = part;
        }
      }

      if (orderNumber || buyerName || phone) {
        results.push({
          orderNumber,
          buyerName,
          phone,
          street,
          number,
          complement: '',
          neighborhood: '',
          city: '',
          cep: '',
          notes: '',
        });
      }
    }
    if (results.length > 0) return results;
  }

  // Strategy 2: Block-based text copied from SPX Motorista Parceiro order details / share sheet
  // Split blocks whenever a new BR.../SPX... tracking code or blank line starts a new entry
  const blocks: string[] = [];
  let currentBlock: string[] = [];

  for (const line of cleaned.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) {
      if (currentBlock.length > 0) {
        blocks.push(currentBlock.join('\n'));
        currentBlock = [];
      }
      continue;
    }
    const startsNewOrder =
      /^(?:pedido|rastreio|spx|tn|código|codigo|order)?\s*[:#-]?\s*(?:BR|SPX)\d{6,}/i.test(
        trimmed
      );
    if (startsNewOrder && currentBlock.length > 0) {
      blocks.push(currentBlock.join('\n'));
      currentBlock = [trimmed];
    } else {
      currentBlock.push(trimmed);
    }
  }
  if (currentBlock.length > 0) {
    blocks.push(currentBlock.join('\n'));
  }

  for (const block of blocks) {
    const orderMatch = block.match(/\b(?:BR|SPX)\d{6,}[A-Z0-9]*\b/i);
    const orderNumber = orderMatch ? orderMatch[0].toUpperCase() : '';

    let phone = '';
    for (const line of block.split('\n')) {
      const stripped = line.replace(/\b(?:BR|SPX)\d{6,}[A-Z0-9]*\b/gi, ' ').trim();
      const found = extractBrazilianPhoneFromText(stripped);
      if (found) {
        phone = found;
        break;
      }
    }

    const cepMatch = block.match(/\b\d{5}-\d{3}\b/);
    const cep = cepMatch ? cepMatch[0] : '';

    let buyerName = '';
    const nameLabeled = block.match(
      /(?:destinat[áa]rio|comprador|cliente|recebedor|nome)\s*[:\-]\s*([^\n|;]+)/i
    );
    if (nameLabeled) {
      buyerName = nameLabeled[1].trim();
    }

    let street = '';
    let number = '';
    const addrLabeled = block.match(
      /(?:endere[çc]o|destino|rua|logradouro)\s*[:\-]\s*([^\n]+)/i
    );
    const rawAddr = addrLabeled
      ? addrLabeled[1].trim()
      : block
          .split('\n')
          .find((l) =>
            /\b(rua|r\.|av\.|avenida|alameda|travessa|estrada|rodovia|praça|praca)\b/i.test(l)
          ) || '';

    if (rawAddr) {
      const mAddr = rawAddr.match(/^(.+?)[,\s]+(?:n[º°.]?\s*)?(\d{1,5}[A-Za-z]?)\b(.*)$/i);
      if (mAddr) {
        street = mAddr[1].trim();
        number = mAddr[2].trim();
      } else {
        street = rawAddr.trim();
      }
    }

    if (!buyerName) {
      // Pick first non-code, non-phone, non-address human-looking line
      const candidateLine = block
        .split('\n')
        .map((l) => l.trim())
        .find((l) => {
          if (l.length < 3 || l.length > 60) return false;
          if (/\b(?:BR|SPX)\d{6,}/i.test(l)) return false;
          if (extractBrazilianPhoneFromText(l)) return false;
          if (rawAddr && l.includes(rawAddr)) return false;
          if (/^\d[\d\s.\-/()]+$/.test(l)) return false;
          return /^[A-Za-zÀ-ÿ\s.'-]+$/.test(l);
        });
      if (candidateLine) buyerName = candidateLine;
    }

    if (orderNumber || buyerName || phone || street) {
      results.push({
        orderNumber,
        buyerName,
        phone,
        street,
        number,
        complement: '',
        neighborhood: '',
        city: '',
        cep,
        notes: '',
      });
    }
  }

  return results;
}

/**
 * Merges orders extracted from SPX Motorista Parceiro (screenshots or copied text)
 * directly into existing route packages, filling in buyer names and phone numbers.
 */
export function mergeSpxOrdersIntoRoute(
  extracted: SpxExtractedOrder[],
  existingPackages: DeliveryPackage[]
): {
  updatedPackages: DeliveryPackage[];
  matchedUpdatedCount: number;
  phonesFilledCount: number;
  namesFilledCount: number;
  unmatchedNewOrders: SpxExtractedOrder[];
} {
  const updated = existingPackages.map((p) => ({ ...p }));
  let matchedUpdatedCount = 0;
  let phonesFilledCount = 0;
  let namesFilledCount = 0;
  const unmatchedNewOrders: SpxExtractedOrder[] = [];

  for (const item of extracted) {
    const cleanExtractedPhone =
      cleanPhone(item.phone) || extractBrazilianPhoneFromText(item.phone);
    const cleanExtractedOrder = normKey(item.orderNumber);
    const cleanExtractedName = normKey(item.buyerName);
    const cleanExtractedAddr =
      item.street && item.number
        ? normKey(`${item.street}${item.number}`)
        : item.street
        ? normKey(item.street)
        : '';

    let matchIdx = -1;

    // 1. Match by SPX Order / Tracking Number
    if (cleanExtractedOrder.length >= 6) {
      matchIdx = updated.findIndex((p) => {
        const pOrder = normKey(p.orderNumber);
        return (
          pOrder === cleanExtractedOrder ||
          (pOrder.length >= 8 &&
            (pOrder.endsWith(cleanExtractedOrder.slice(-8)) ||
              cleanExtractedOrder.endsWith(pOrder.slice(-8))))
        );
      });
    }

    // 2. Match by Street + Number
    if (matchIdx < 0 && cleanExtractedAddr.length >= 6) {
      matchIdx = updated.findIndex((p) => {
        const pAddr = normKey(`${p.street}${p.number}`);
        return (
          pAddr === cleanExtractedAddr ||
          (item.number &&
            normKey(p.number) === normKey(item.number) &&
            normKey(p.street).includes(normKey(item.street).slice(0, 10)))
        );
      });
    }

    // 3. Match by Buyer Name (only if non-generic)
    if (matchIdx < 0 && cleanExtractedName.length >= 5 && !isGenericBuyerName(item.buyerName)) {
      matchIdx = updated.findIndex((p) => {
        const pName = normKey(p.buyerName);
        return pName === cleanExtractedName || (pName.length >= 6 && cleanExtractedName.includes(pName));
      });
    }

    if (matchIdx >= 0) {
      const target = updated[matchIdx];
      let changed = false;

      if (cleanExtractedPhone && cleanExtractedPhone !== target.phone) {
        target.phone = cleanExtractedPhone;
        phonesFilledCount++;
        changed = true;
      }

      if (
        item.buyerName.trim() &&
        !isGenericBuyerName(item.buyerName) &&
        (isGenericBuyerName(target.buyerName) ||
          item.buyerName.trim().length > target.buyerName.trim().length)
      ) {
        target.buyerName = item.buyerName.trim();
        namesFilledCount++;
        changed = true;
      }

      if (item.complement.trim() && !target.complement.trim()) {
        target.complement = item.complement.trim();
        changed = true;
      }

      if (item.notes.trim() && !target.notes) {
        target.notes = item.notes.trim();
        changed = true;
      }

      if (changed) {
        matchedUpdatedCount++;
      }
    } else if (item.street.trim() || item.orderNumber.trim()) {
      unmatchedNewOrders.push({
        ...item,
        phone: cleanExtractedPhone,
      });
    }
  }

  return {
    updatedPackages: updated,
    matchedUpdatedCount,
    phonesFilledCount,
    namesFilledCount,
    unmatchedNewOrders,
  };
}

export const SPX_ANDROID_PACKAGE = 'com.shopee.spx.driver.brazil';
export const SPX_PLAY_STORE_URL = `https://play.google.com/store/apps/details?id=${SPX_ANDROID_PACKAGE}`;
export const SPX_ANDROID_INTENT_URL = `intent://#Intent;action=android.intent.action.MAIN;category=android.intent.category.LAUNCHER;package=${SPX_ANDROID_PACKAGE};S.browser_fallback_url=${encodeURIComponent(
  SPX_PLAY_STORE_URL
)};end`;

export function isAndroidDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /android/i.test(navigator.userAgent || '');
}

/**
 * Returns the best direct launch href for an <a target="_blank" rel="noopener noreferrer"> element
 * so the browser preserves the native user gesture (even inside iframes).
 */
export function getSpxAppLaunchUrl(): string {
  return isAndroidDevice() ? SPX_ANDROID_INTENT_URL : SPX_PLAY_STORE_URL;
}

/**
 * Copies the SPX order code to clipboard without blocking the native anchor click.
 */
export function copySpxOrderCodeForLaunch(orderNumber?: string): string {
  if (orderNumber && typeof navigator !== 'undefined' && navigator.clipboard) {
    void navigator.clipboard.writeText(orderNumber).catch(() => {});
  }
  if (isAndroidDevice()) {
    return orderNumber
      ? `Código ${orderNumber} copiado! Abrindo o app SPX Motorista Parceiro...`
      : 'Abrindo o app SPX Motorista Parceiro...';
  }
  return orderNumber
    ? `Código ${orderNumber} copiado! Abrindo página do SPX Motorista Parceiro (no celular Android, abre direto o app).`
    : 'Abrindo página oficial do SPX Motorista Parceiro (no celular Android, abre direto o app instalado).';
}


import { DeliveryPackage } from '../types/logistics';
import { cleanPhone, formatPhoneDisplay } from './spreadsheetParser';

export type WhatsAppLaunchMode = 'installed_app' | 'installed_business' | 'web';

const WA_LAUNCH_MODE_KEY = 'rotavoz_wa_launch_mode_v1';

export function getSavedWhatsAppLaunchMode(): WhatsAppLaunchMode {
  if (typeof window === 'undefined') return 'installed_app';
  try {
    const saved = window.localStorage.getItem(WA_LAUNCH_MODE_KEY);
    if (saved === 'installed_app' || saved === 'installed_business' || saved === 'web') {
      return saved;
    }
  } catch {
    // ignore
  }
  return 'installed_app';
}

export function setSavedWhatsAppLaunchMode(mode: WhatsAppLaunchMode): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(WA_LAUNCH_MODE_KEY, mode);
  } catch {
    // ignore
  }
}

export interface BuyerAutoIdentity {
  buyerFirstName: string;
  buyerFullName: string;
  phone: string;
  phoneDisplay: string;
  orderNumbers: string[];
  ordersLabel: string;
  streetName: string;
  number: string;
  complement: string;
  neighborhood: string;
  city: string;
  cep: string;
  fullAddress: string;
  packageCount: number;
  platform: string;
}

export interface WhatsAppMessageContext {
  pkg: DeliveryPackage;
  etaTime: string;
  packageCountForBuyer: number;
  driverName: string;
  /** Optional list of all packages for this same buyer so all order numbers are combined */
  buyerPackages?: DeliveryPackage[];
}

/**
 * Automatically identifies the buyer name, phone, associated order number(s),
 * and full address from one or more delivery packages for the same customer.
 */
export function extractBuyerAutoIdentity(
  pkg: DeliveryPackage,
  buyerPackages?: DeliveryPackage[]
): BuyerAutoIdentity {
  const group = buyerPackages && buyerPackages.length > 0 ? buyerPackages : [pkg];

  // Pick the richest name, phone, and address available across the buyer's packages
  const bestNamePkg =
    group.find(
      (p) =>
        p.buyerName &&
        !p.buyerName.startsWith('Cliente #') &&
        p.buyerName.toLowerCase() !== 'destinatário'
    ) || pkg;

  const bestPhonePkg = group.find((p) => cleanPhone(p.phone).length >= 10) || pkg;
  const bestAddrPkg =
    group.find(
      (p) =>
        p.street &&
        p.street !== 'Endereço da Planilha' &&
        p.street !== 'Endereço capturado via APK'
    ) || pkg;

  const rawName = (bestNamePkg.buyerName || pkg.buyerName || 'Cliente').trim();
  const buyerFirstName = rawName.split(/\s+/)[0] || rawName;

  const cleanedPhone = cleanPhone(bestPhonePkg.phone || pkg.phone || '');
  const phoneDisplay = cleanedPhone ? formatPhoneDisplay(cleanedPhone) : 'Sem telefone';

  const orderNumbers = Array.from(
    new Set(group.map((p) => (p.orderNumber || '').trim()).filter(Boolean))
  );
  const ordersLabel =
    orderNumbers.length > 2
      ? `${orderNumbers.slice(0, -1).join(', ')} e ${orderNumbers[orderNumbers.length - 1]}`
      : orderNumbers.length === 2
      ? `${orderNumbers[0]} e ${orderNumbers[1]}`
      : orderNumbers[0] || pkg.orderNumber || 'S/N';

  // Ensure street name does not duplicate the house number
  const streetName = (bestAddrPkg.street || pkg.street || '')
    .replace(/,\s*\d+[A-Za-z]?\s*$/, '')
    .trim();
  const number = (bestAddrPkg.number || pkg.number || 'S/N').trim();
  const complement = (bestAddrPkg.complement || pkg.complement || '').trim();
  const neighborhood = (bestAddrPkg.neighborhood || pkg.neighborhood || '').trim();
  const city = (bestAddrPkg.city || pkg.city || '').trim();
  const cep = (bestAddrPkg.cep || pkg.cep || '').trim();

  const isPlaceholderAddr =
    !streetName ||
    /^endere[cç]o da planilha$/i.test(streetName) ||
    /^endere[cç]o capturado via apk$/i.test(streetName);
  const formattedNumber = !number || /^s\/?n$/i.test(number) ? 'S/N' : `nº ${number}`;

  const addressParts = isPlaceholderAddr
    ? [neighborhood, city].filter(Boolean)
    : [
        `${streetName}, ${formattedNumber}${complement ? ` (${complement})` : ''}`,
        neighborhood,
        city,
      ].filter(Boolean);
  const fullAddress = addressParts.join(' - ') || streetName;

  return {
    buyerFirstName,
    buyerFullName: rawName,
    phone: cleanedPhone,
    phoneDisplay,
    orderNumbers,
    ordersLabel,
    streetName,
    number,
    complement,
    neighborhood,
    city,
    cep,
    fullAddress,
    packageCount: group.length,
    platform: pkg.platform || 'Shopee',
  };
}

export function renderWhatsAppMessage(
  template: string,
  ctx: WhatsAppMessageContext
): string {
  const { pkg, etaTime, packageCountForBuyer, driverName, buyerPackages } = ctx;
  const identity = extractBuyerAutoIdentity(pkg, buyerPackages);
  const count = Math.max(packageCountForBuyer, identity.packageCount, identity.orderNumbers.length);
  const packagesText = count > 1 ? `${count} pacotes` : '1 pacote';

  let message = template
    .replace(/\{comprador\}/gi, identity.buyerFullName)
    .replace(/\{primeiro_nome\}/gi, identity.buyerFirstName)
    .replace(/\{nome_completo\}/gi, identity.buyerFullName)
    .replace(/\{telefone\}/gi, identity.phoneDisplay)
    .replace(/\{whatsapp\}/gi, identity.phoneDisplay)
    .replace(/\{pedido\}/gi, identity.ordersLabel)
    .replace(/\{rua\}/gi, identity.streetName)
    .replace(/\{numero\}/gi, identity.number)
    .replace(/\{complemento\}/gi, identity.complement)
    .replace(/\{bairro\}/gi, identity.neighborhood)
    .replace(/\{cidade\}/gi, identity.city)
    .replace(/\{cep\}/gi, identity.cep)
    .replace(/\{endereco\}/gi, identity.fullAddress)
    .replace(/\{pacotes\}/gi, packagesText)
    .replace(/\{previsao\}/gi, etaTime || 'em breve')
    .replace(/\{plataforma\}/gi, identity.platform)
    .replace(/\{motorista\}/gi, driverName || 'seu entregador');

  // If the buyer has 2 or more orders, automatically pluralize singular phrasing in the template
  if (identity.orderNumbers.length > 1) {
    message = message
      .replace(/\bSeu pedido nº\b/g, 'Seus pedidos nº')
      .replace(/\bseu pedido nº\b/g, 'seus pedidos nº')
      .replace(/\bjá saiu para entrega\b/gi, 'já saíram para entrega');
  }

  // Clean up any double spaces
  message = message.replace(/\s{2,}/g, ' ').trim();

  // Guarantee automatic inclusion of buyer name, order numbers, street/address, and phone from spreadsheet
  const missingDetails: string[] = [];
  if (
    identity.buyerFullName &&
    !message.toLowerCase().includes(identity.buyerFirstName.toLowerCase())
  ) {
    missingDetails.push(`Cliente: ${identity.buyerFullName}`);
  }
  if (
    identity.ordersLabel &&
    !identity.orderNumbers.every((ord) => message.includes(ord))
  ) {
    missingDetails.push(
      `${identity.orderNumbers.length > 1 ? 'Pedidos nº' : 'Pedido nº'} ${identity.ordersLabel}`
    );
  }
  const isPlaceholderStreet =
    !identity.streetName ||
    /^endere[cç]o da planilha$/i.test(streetNameCheck(identity.streetName)) ||
    /^endere[cç]o capturado via apk$/i.test(streetNameCheck(identity.streetName));
  if (
    !isPlaceholderStreet &&
    !message.toLowerCase().includes(identity.streetName.toLowerCase())
  ) {
    const numLabel =
      !identity.number || /^s\/?n$/i.test(identity.number) ? 'S/N' : `nº ${identity.number}`;
    missingDetails.push(`Endereço: ${identity.streetName}, ${numLabel}`);
  }
  if (
    identity.phone &&
    !message.includes(identity.phoneDisplay) &&
    !message.includes(identity.phone)
  ) {
    missingDetails.push(`Tel: ${identity.phoneDisplay}`);
  }

  if (missingDetails.length > 0) {
    message = `${message} (${missingDetails.join(' · ')})`;
  }

  const orderHeaderPrefix =
    identity.orderNumbers.length > 1
      ? `Pedidos: ${identity.ordersLabel} — Cliente: ${identity.buyerFullName}`
      : `Pedido: ${identity.ordersLabel} — Cliente: ${identity.buyerFullName}`;

  if (!message.startsWith('Pedido:') && !message.startsWith('Pedidos:')) {
    message = `${orderHeaderPrefix}\n${message}`;
  }

  return message;
}

function streetNameCheck(s: string): string {
  return String(s || '').trim();
}

export type WhatsAppPhoneIssueCode =
  | 'valid'
  | 'missing'
  | 'incomplete'
  | 'invalid_ddd'
  | 'landline'
  | 'masked_or_dummy';

export interface WhatsAppPhoneValidation {
  isValid: boolean;
  code: WhatsAppPhoneIssueCode;
  reason: string;
  normalizedPhone: string;
}

const VALID_BRAZIL_DDDS = new Set([
  11, 12, 13, 14, 15, 16, 17, 18, 19,
  21, 22, 24, 27, 28,
  31, 32, 33, 34, 35, 37, 38,
  41, 42, 43, 44, 45, 46, 47, 48, 49,
  51, 53, 54, 55,
  61, 62, 63, 64, 65, 66, 67, 68, 69,
  71, 73, 74, 75, 77, 79,
  81, 82, 83, 84, 85, 86, 87, 88, 89,
  91, 92, 93, 94, 95, 96, 97, 98, 99,
]);

/**
 * Extracts local Brazilian digits (DDD + 8 or 9 subscriber digits) by stripping
 * +55 / 0055 country codes, carrier prefixes like 015/021, and leading 0 before DDD.
 */
function extractBrazilLocalDigits(digits: string): string {
  if (!digits) return '';
  if (digits.startsWith('0055') && (digits.length === 14 || digits.length === 15)) {
    return digits.slice(4);
  }
  if (digits.startsWith('55') && (digits.length === 12 || digits.length === 13)) {
    return digits.slice(2);
  }
  // Carrier prefix: 0XX + DDD + 8/9 digits (13 or 14 digits starting with 0)
  if (digits.startsWith('0') && (digits.length === 13 || digits.length === 14)) {
    return digits.slice(3);
  }
  // Leading 0 before DDD: 0 + DDD + 8/9 digits (11 or 12 digits)
  if (digits.startsWith('0') && (digits.length === 11 || digits.length === 12)) {
    return digits.slice(1);
  }
  return digits;
}

/**
 * Normalizes a Brazilian phone number into full E.164 digits (`55` + DDD + 8 or 9 digits),
 * automatically adding the 9th digit to 10-digit mobile numbers (`DDD + [6-9]XXXXXXX`).
 */
export function normalizeWhatsAppDigits(rawPhone: string): string {
  const digits = String(rawPhone || '').replace(/\D/g, '');
  if (!digits || digits.length < 8) return '';

  const local = extractBrazilLocalDigits(digits);

  // If 10 digits (DDD + 8 digits) and starts with mobile prefix 6, 7, 8, or 9, insert leading 9
  if (local.length === 10) {
    const ddd = local.slice(0, 2);
    const subscriber = local.slice(2);
    if (/^[6-9]/.test(subscriber)) {
      return `55${ddd}9${subscriber}`;
    }
    return `55${local}`;
  }

  if (local.length === 11) {
    return `55${local}`;
  }

  return digits.startsWith('55') ? digits : `55${digits}`;
}

/**
 * Validates whether a phone number can receive WhatsApp messages.
 * Supports 11-digit mobile numbers, 10-digit mobile numbers (auto-normalized with 9),
 * and 10-digit WhatsApp Business fixed/commercial numbers so valid recipients are never skipped.
 */
export function validateWhatsAppPhone(rawPhone: string): WhatsAppPhoneValidation {
  const raw = String(rawPhone || '').trim();
  if (!raw) {
    return {
      isValid: false,
      code: 'missing',
      reason: 'Cliente sem número de telefone na planilha',
      normalizedPhone: '',
    };
  }

  if (/\*{2,}|ramal|0800/i.test(raw)) {
    return {
      isValid: false,
      code: 'masked_or_dummy',
      reason: 'Número mascarado (****) ou central 0800 da plataforma',
      normalizedPhone: cleanPhone(raw),
    };
  }

  const digits = raw.replace(/\D/g, '');
  if (!digits || digits.length < 8) {
    return {
      isValid: false,
      code: 'incomplete',
      reason: `Número incompleto com apenas ${digits.length} dígitos`,
      normalizedPhone: '',
    };
  }

  const localDigits = extractBrazilLocalDigits(digits);

  if (localDigits.length >= 10 && localDigits.length <= 11) {
    const ddd = Number(localDigits.slice(0, 2));
    if (!VALID_BRAZIL_DDDS.has(ddd)) {
      return {
        isValid: false,
        code: 'invalid_ddd',
        reason: `DDD ${localDigits.slice(0, 2)} inválido`,
        normalizedPhone: normalizeWhatsAppDigits(raw),
      };
    }
  }

  const normalizedPhone = normalizeWhatsAppDigits(raw);
  return {
    isValid: true,
    code: 'valid',
    reason: '',
    normalizedPhone,
  };
}

export function isRunningInIframe(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

/**
 * Ensures message text fits safely within WhatsApp's URL length limit so links never fail with blank pages / 414 errors.
 */
function encodeSafeWhatsAppMessage(message: string, maxEncodedChars = 3000): string {
  const trimmed = String(message || '').trim();
  if (!trimmed) return '';
  let encoded = encodeURIComponent(trimmed);
  if (encoded.length <= maxEncodedChars) return encoded;

  // Binary-shrink to fit cleanly within maxEncodedChars without splitting surrogate pairs
  let cut = Math.min(trimmed.length, Math.floor(maxEncodedChars / 1.5));
  let safe = trimmed.slice(0, cut);
  encoded = encodeURIComponent(`${safe}...`);
  while (encoded.length > maxEncodedChars && cut > 80) {
    cut = Math.floor(cut * 0.85);
    safe = trimmed.slice(0, cut);
    encoded = encodeURIComponent(`${safe}...`);
  }
  return encoded;
}

/**
 * Returns the safest anchor target for a WhatsApp link.
 * Never returns '_top' because cross-origin iframes silently block top-level navigation.
 */
export function getWhatsAppLinkTarget(url: string): '_blank' | '_self' {
  if (url.startsWith('http://') || url.startsWith('https://')) {
    return '_blank';
  }
  return isRunningInIframe() ? '_blank' : '_self';
}

/**
 * Builds the WhatsApp URL according to the chosen launch mode:
 * - 'installed_app' (default): uses `https://api.whatsapp.com/send?phone=...&text=...`
 *   WhatsApp's official universal launcher opens the installed WhatsApp app directly on Android/iOS,
 *   triggers WhatsApp Desktop on PC/Mac (with instant Web fallback if not installed), and works inside iframes.
 * - 'installed_business': uses Android `intent://` for WhatsApp Business outside iframes with `api.whatsapp.com` fallback.
 * - 'web': uses `https://web.whatsapp.com/send?phone=...&text=...` on desktop (and `api.whatsapp.com` on mobile where Web is unsupported).
 */
export function buildWhatsAppUrl(
  phone: string,
  message: string,
  mode?: WhatsAppLaunchMode
): string {
  const activeMode = mode || getSavedWhatsAppLaunchMode();
  const normalized = normalizeWhatsAppDigits(phone) || cleanPhone(phone);
  const encoded = encodeSafeWhatsAppMessage(message);
  const inIframe = isRunningInIframe();
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  const isAndroid = /android/i.test(ua);
  const isMobile = /android|iphone|ipad|ipod|mobile/i.test(ua);

  const apiAppLink = normalized
    ? `https://api.whatsapp.com/send?phone=${normalized}&text=${encoded}`
    : `https://api.whatsapp.com/send?text=${encoded}`;

  if (activeMode === 'web') {
    // web.whatsapp.com redirects to a download page on phones, so use api.whatsapp.com on mobile
    if (isMobile) {
      return apiAppLink;
    }
    if (!normalized) {
      return `https://web.whatsapp.com/send?text=${encoded}`;
    }
    return `https://web.whatsapp.com/send?phone=${normalized}&text=${encoded}`;
  }

  if (activeMode === 'installed_business') {
    if (isAndroid && !inIframe) {
      const query = normalized ? `phone=${normalized}&text=${encoded}` : `text=${encoded}`;
      return `intent://send?${query}#Intent;scheme=whatsapp;package=com.whatsapp.w4b;S.browser_fallback_url=${encodeURIComponent(
        apiAppLink
      )};end`;
    }
    return apiAppLink;
  }

  // Default: 'installed_app' -> official universal App Link / Universal Link / Desktop launcher
  return apiAppLink;
}

/**
 * Launches WhatsApp safely without using blocked target="_top" or window.open.
 */
export function launchWhatsAppNow(
  phone: string,
  message: string,
  mode?: WhatsAppLaunchMode
): string {
  const activeMode = mode || getSavedWhatsAppLaunchMode();
  const url = buildWhatsAppUrl(phone, message, activeMode);

  if (typeof document === 'undefined') return url;

  const a = document.createElement('a');
  a.href = url;
  a.target = getWhatsAppLinkTarget(url);
  a.rel = 'noopener noreferrer';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  return url;
}

/**
 * Launches multiple WhatsApp chats simultaneously inside a direct user click gesture.
 * Uses real <a> element clicks (no window.open / no target="_top") so browsers can open
 * parallel tabs/chats in a single click when pop-ups are allowed.
 */
export function launchWhatsAppBatchSimultaneous(
  recipients: Array<{ phone: string; message: string }>,
  mode?: WhatsAppLaunchMode
): number {
  if (typeof document === 'undefined' || recipients.length === 0) return 0;
  const activeMode = mode || getSavedWhatsAppLaunchMode();
  let launched = 0;

  for (const r of recipients) {
    const url = buildWhatsAppUrl(r.phone, r.message, activeMode);
    const a = document.createElement('a');
    a.href = url;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    launched += 1;
  }

  return launched;
}

export function buildSmsFallbackUrl(phone: string, message: string): string {
  const digits = String(phone || '').replace(/\D/g, '');
  const local =
    digits.startsWith('55') && digits.length >= 12 ? `+${digits}` : digits;
  const encoded = encodeURIComponent(message);
  return local ? `sms:${local}?body=${encoded}` : `sms:?body=${encoded}`;
}

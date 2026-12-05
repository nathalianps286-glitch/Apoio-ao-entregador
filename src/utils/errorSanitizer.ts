export function isUsableClientKey(val?: string | null): boolean {
  const k = String(val || '').trim();
  if (!k || k.length < 16) return false;
  if (/^(MY_|YOUR_|PLACEHOLDER|REPLACE_|INSERT_|TEST_|DEMO_KEY)/i.test(k)) return false;
  if (k === 'undefined' || k === 'null') return false;
  return true;
}

export function isApiKeyOrRawError(raw: string): boolean {
  return /API[_\s-]*key|pass a valid API key|API_KEY_INVALID|InvalidKeyMapError|INVALID_ARGUMENT|REQUEST_DENIED|PERMISSION_DENIED|not authorized to use this API|GEMINI_API_KEY|GOOGLE_MAPS_API_KEY|RefererNotAllowedMapError|ApiNotActivatedMapError/i.test(
    raw
  );
}

export function sanitizeUserFacingError(raw: unknown, fallbackPtBr: string): string {
  const msg = raw instanceof Error ? raw.message : String(raw || '');
  const trimmed = msg.trim();
  if (!trimmed) return fallbackPtBr;
  if (isApiKeyOrRawError(trimmed)) return fallbackPtBr;
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) return fallbackPtBr;
  return trimmed;
}

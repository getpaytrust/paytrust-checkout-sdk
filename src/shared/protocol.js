// Protocolo de mensagens entre o site da loja (SDK) e o iframe da PayTrust.
// Toda mensagem leva a marca "paytrust", a versão e o canal aleatório criado na montagem.
// Os dois lados conferem origem (event.origin) e remetente (event.source) antes de aceitar.

export const PROTOCOL = 'paytrust';
export const VERSION = 1;

/** Mensagens do site para o iframe. */
export const ToFrame = Object.freeze({
  Style: 'style',
  Tokenize: 'tokenize',
  Clear: 'clear',
  Focus: 'focus',
});

/** Mensagens do iframe para o site. */
export const FromFrame = Object.freeze({
  Ready: 'ready',
  Change: 'change',
  Resize: 'resize',
  Result: 'result',
  Fatal: 'fatal',
});

export function envelope(channel, type, payload, id) {
  return { pt: PROTOCOL, v: VERSION, channel, type, id, payload };
}

/** Confere se uma mensagem recebida pertence ao canal e veio da janela e origem esperadas. */
export function accept(event, { channel, origin, source }) {
  const data = event?.data;
  if (!data || typeof data !== 'object') return null;
  if (data.pt !== PROTOCOL || data.v !== VERSION || data.channel !== channel) return null;
  if (origin && event.origin !== origin) return null;
  if (source && event.source !== source) return null;
  if (typeof data.type !== 'string') return null;
  return data;
}

export function randomId(bytes = 16) {
  const a = new Uint8Array(bytes);
  globalThis.crypto.getRandomValues(a);
  return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Propriedades de CSS que a loja pode aplicar nos campos do iframe. Lista fechada: sem url(), sem posicionamento. */
export const STYLE_PROPS = [
  'color',
  'fontFamily',
  'fontSize',
  'fontWeight',
  'letterSpacing',
  'lineHeight',
  'backgroundColor',
  'borderColor',
  'borderRadius',
  'borderWidth',
  'padding',
  'placeholderColor',
  'labelColor',
  'errorColor',
  'focusColor',
];

export function sanitizeStyle(input) {
  const out = {};
  if (!input || typeof input !== 'object') return out;
  for (const key of STYLE_PROPS) {
    const v = input[key];
    if (typeof v !== 'string' && typeof v !== 'number') continue;
    const s = String(v);
    // Bloqueia url(), expressões, @import, escapes e qualquer coisa fora de um valor simples.
    if (s.length > 120 || /url\s*\(|expression|@import|[;{}<>\\]|javascript:/i.test(s)) continue;
    out[key] = s;
  }
  return out;
}

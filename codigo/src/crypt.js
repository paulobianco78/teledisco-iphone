// Compatível com o "rclone crypt" (filename_encryption=standard,
// directory_name_encryption=true, sem password2/salt).
import { ecb } from "@noble/ciphers/aes";
import { secretbox } from "@noble/ciphers/salsa";
import { scryptAsync } from "@noble/hashes/scrypt";

const DEFAULT_SALT = new Uint8Array([0xa8, 0x0d, 0xf4, 0x3a, 0x8f, 0xbd, 0x03, 0x08,
  0xa7, 0xca, 0xb8, 0x3e, 0x58, 0x1f, 0x86, 0xb1]);
export const MAGIC = new TextEncoder().encode("RCLONE\x00\x00");
export const HEADER = 32;          // 8 (magic) + 24 (nonce)
export const BLOCK = 64 * 1024;    // texto puro por bloco
export const EBLOCK = BLOCK + 16;  // bloco cifrado (tag Poly1305 + dados)

export async function deriveKeys(password, onProgress) {
  const pw = new TextEncoder().encode(password);
  const key = await scryptAsync(pw, DEFAULT_SALT, {
    N: 16384, r: 8, p: 1, dkLen: 80, onProgress, asyncTick: 20,
  });
  return { dataKey: key.slice(0, 32), nameKey: key.slice(32, 64), nameTweak: key.slice(64, 80) };
}

// ---------- nomes (EME + base32hex) ----------
function xor(out, a, b) { for (let i = 0; i < 16; i++) out[i] = a[i] ^ b[i]; }
function mulBy2(x) {
  const t = new Uint8Array(16);
  t[0] = (x[0] << 1) & 0xff;
  if (x[15] >= 128) t[0] ^= 135;
  for (let j = 1; j < 16; j++) t[j] = ((x[j] << 1) & 0xff) + (x[j - 1] >= 128 ? 1 : 0);
  x.set(t);
}

function eme(key, tweak, input, encrypt) {
  // (o noble recusa reutilizar a instância para cifrar; ECB é por bloco, então
  // uma instância nova por chamada dá o mesmo resultado)
  const aes = (b) => { const c = ecb(key, { disablePadding: true }); return encrypt ? c.encrypt(b) : c.decrypt(b); };
  const enc0 = ecb(key, { disablePadding: true }).encrypt(new Uint8Array(16));
  const m = input.length / 16;
  if (!Number.isInteger(m) || m < 1 || m > 128) throw new Error("tamanho inválido");
  const L = [];
  const li = enc0.slice();
  for (let i = 0; i < m; i++) { mulBy2(li); L.push(li.slice()); }
  const C = new Uint8Array(input.length);
  const pp = new Uint8Array(16);
  for (let j = 0; j < m; j++) {
    xor(pp, input.subarray(j * 16, j * 16 + 16), L[j]);
    C.set(aes(pp), j * 16);
  }
  const MP = new Uint8Array(16);
  xor(MP, C.subarray(0, 16), tweak);
  for (let j = 1; j < m; j++) xor(MP, MP, C.subarray(j * 16, j * 16 + 16));
  const MC = aes(MP);
  const M = new Uint8Array(16);
  xor(M, MP, MC);
  for (let j = 1; j < m; j++) {
    mulBy2(M);
    const blk = C.subarray(j * 16, j * 16 + 16);
    xor(blk, blk, M);
  }
  const ccc1 = new Uint8Array(16);
  xor(ccc1, MC, tweak);
  for (let j = 1; j < m; j++) xor(ccc1, ccc1, C.subarray(j * 16, j * 16 + 16));
  C.set(ccc1, 0);
  for (let j = 0; j < m; j++) {
    const blk = C.subarray(j * 16, j * 16 + 16);
    const t = aes(blk.slice());
    xor(blk, t, L[j]);
  }
  return C;
}

const B32 = "0123456789abcdefghijklmnopqrstuv";
function b32encode(bytes) {
  let out = "", bits = 0, val = 0;
  for (const b of bytes) {
    val = (val << 8) | b; bits += 8;
    while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(val << (5 - bits)) & 31];
  return out;
}
function b32decode(s) {
  s = s.toLowerCase();
  const out = []; let bits = 0, val = 0;
  for (const ch of s) {
    const v = B32.indexOf(ch);
    if (v < 0) throw new Error("base32 inválido");
    val = ((val << 5) | v) & 0xffff; bits += 5;
    if (bits >= 8) { out.push((val >>> (bits - 8)) & 0xff); bits -= 8; }
  }
  return new Uint8Array(out);
}

export function decryptName(keys, enc) {
  const raw = b32decode(enc);
  if (raw.length === 0 || raw.length % 16) throw new Error("nome cifrado inválido");
  const p = eme(keys.nameKey, keys.nameTweak, raw, false);
  const pad = p[p.length - 1];
  if (pad < 1 || pad > 16) throw new Error("padding inválido (senha errada?)");
  for (let i = p.length - pad; i < p.length; i++) if (p[i] !== pad) throw new Error("padding inválido (senha errada?)");
  return new TextDecoder("utf-8", { fatal: true }).decode(p.subarray(0, p.length - pad));
}

export function encryptName(keys, name) {
  const b = new TextEncoder().encode(name);
  const pad = 16 - (b.length % 16);
  const p = new Uint8Array(b.length + pad);
  p.set(b); p.fill(pad, b.length);
  return b32encode(eme(keys.nameKey, keys.nameTweak, p, true));
}

// ---------- conteúdo ----------
export function encryptedSize(plain) {
  const full = Math.floor(plain / BLOCK), rest = plain % BLOCK;
  return HEADER + full * EBLOCK + (rest ? rest + 16 : 0);
}
export function plainSize(enc) {
  if (enc < HEADER) throw new Error("arquivo cifrado curto demais");
  const body = enc - HEADER;
  const full = Math.floor(body / EBLOCK), rest = body % EBLOCK;
  if (rest && rest <= 16) throw new Error("tamanho cifrado inválido");
  return full * BLOCK + (rest ? rest - 16 : 0);
}

export function nonceAdd(nonce, n) {
  const out = Uint8Array.from(nonce);
  let carry = n;
  for (let i = 0; i < 24 && carry > 0; i++) {
    const s = out[i] + (carry % 256);
    out[i] = s & 0xff;
    carry = Math.floor(carry / 256) + (s >> 8);
  }
  return out;
}

export function parseHeader(h) {
  for (let i = 0; i < 8; i++) if (h[i] !== MAGIC[i]) throw new Error("não é um arquivo do rclone crypt");
  return Uint8Array.from(h.subarray(8, 32));
}

/** Decifra o bloco número `i` (bytes cifrados do bloco, com a tag). */
export function decryptBlock(keys, nonce, i, eblock) {
  try {
    return secretbox(keys.dataKey, nonceAdd(nonce, i)).open(Uint8Array.from(eblock));
  } catch {
    throw new Error("falha ao decifrar (senha errada ou arquivo corrompido)");
  }
}

export function encryptBlock(keys, nonce, i, plain) {
  return secretbox(keys.dataKey, nonceAdd(nonce, i)).seal(Uint8Array.from(plain));
}

export function newHeader() {
  const nonce = crypto.getRandomValues(new Uint8Array(24));
  const h = new Uint8Array(HEADER);
  h.set(MAGIC); h.set(nonce, 8);
  return { header: h, nonce };
}

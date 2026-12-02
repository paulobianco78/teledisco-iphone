import fs from "node:fs"; import path from "node:path"; import { execFileSync } from "node:child_process";
import * as C from "../src/crypt.js";
const keys = await C.deriveKeys("uma senha de teste longa");
const raw = "/tmp/rct/raw", plain = "/tmp/rct/plain";
function decFile(buf) {
  const nonce = C.parseHeader(buf.subarray(0, 32)); const out = [];
  for (let i = 0, off = 32; off < buf.length; i++, off += C.EBLOCK)
    out.push(C.decryptBlock(keys, nonce, i, buf.subarray(off, Math.min(off + C.EBLOCK, buf.length))));
  return Buffer.concat(out);
}
let n = 0;
function walk(d, rel) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const name = C.decryptName(keys, e.name);
    if (C.encryptName(keys, name) !== e.name) throw new Error("encryptName mismatch " + name);
    const r = path.join(rel, name), p = path.join(d, e.name);
    if (e.isDirectory()) walk(p, r);
    else {
      const b = fs.readFileSync(p);
      if (C.plainSize(b.length) !== fs.statSync(path.join(plain, r)).size) throw new Error("size " + r);
      if (!decFile(b).equals(fs.readFileSync(path.join(plain, r)))) throw new Error("content " + r);
      n++; console.log("ok", r);
    }
  }
}
walk(raw, "");
// JS -> rclone
const data = fs.readFileSync("/tmp/rct/plain/Fotos 2026/um nome bem comprido de arquivo que passa de dezesseis bytes.jpg");
const { header, nonce } = C.newHeader(); const parts = [header];
for (let i = 0, o = 0; o < data.length; i++, o += C.BLOCK) parts.push(C.encryptBlock(keys, nonce, i, data.subarray(o, o + C.BLOCK)));
const enc = Buffer.concat(parts);
if (enc.length !== C.encryptedSize(data.length)) throw new Error("encryptedSize");
const nm = C.encryptName(keys, "enviado pelo iPhone ç.jpg");
fs.writeFileSync(path.join(raw, nm), enc);
const back = execFileSync("rclone", ["cat", "tc:enviado pelo iPhone ç.jpg"], { env: { ...process.env, RCLONE_CONFIG: "/tmp/rct/rclone.conf" }, maxBuffer: 1e8 });
if (!back.equals(data)) throw new Error("rclone could not read JS file");
fs.unlinkSync(path.join(raw, nm));
const bad = await C.deriveKeys("senha errada");
try { C.decryptName(bad, "ahies5jc5kejafis9kgsahd7lk"); console.log("WARN wrong pw name decoded"); } catch (e) { console.log("wrong pw rejected:", e.message); }
console.log("ALL OK", n, "files + JS->rclone roundtrip");

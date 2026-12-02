// O "disco": junta o índice (SQLite do canal) + envios pendentes do iPhone,
// decifra nomes e lê/envia arquivos no formato do rclone crypt.
import initSqlJs from "sql.js/dist/sql-wasm.js";
import * as C from "./crypt.js";
import { INBOX_TAG } from "./const.js";

export const PART = 1900 * 1024 * 1024;
export const TRASH = "Lixeira do TeleDisco";       // mesmo limite por parte do PC
const GROUP = 64;                              // blocos de 64 KB por leitura (~4 MB)

let SQL, sqlDir = "";
export function setSqlDir(d) { sqlDir = d; }
async function sql() {
  if (!SQL) SQL = await initSqlJs({ locateFile: (f) => sqlDir + f });
  return SQL;
}

/** Interface mínima do armazenamento (Tg real ou falso nos testes):
 *  download(msgId, offset, length, signal), uploadDocument(...), sendText(t), deleteMessages(ids) */
export class Drive {
  constructor(store, keys) {
    this.store = store;
    this.keys = keys;
    this.nameCache = new Map();
  }

  name(enc) {
    let n = this.nameCache.get(enc);
    if (n === undefined) {
      try { n = C.decryptName(this.keys, enc); } catch { n = null; }
      this.nameCache.set(enc, n);
    }
    return n;
  }

  /** Monta a árvore a partir do índice e da lista de envios pendentes. */
  async load(indexBytes, inbox) {
    const S = await sql();
    const db = new S.Database(indexBytes);
    const nodes = new Map();
    try {
      const r = db.exec("SELECT id, parent_id, name, is_dir, size, mtime FROM nodes");
      for (const [id, parent, name, isDir, size, mtime] of r[0]?.values || []) {
        nodes.set(id, { id, parent, enc: name, isDir: !!isDir, size, mtime, parts: [], children: [] });
      }
      const c = db.exec("SELECT node_id, msg_id, size FROM chunks ORDER BY node_id, idx");
      for (const [nid, msg, size] of c[0]?.values || []) nodes.get(nid)?.parts.push([msg, size]);
    } finally { db.close(); }
    for (const n of nodes.values()) {
      if (n.parent != null) nodes.get(n.parent)?.children.push(n);
    }
    this.root = nodes.get(1);
    if (!this.root) throw new Error("Índice vazio ou inválido");
    this.root.name = "";
    this.fid = -1;
    this.byId = new Map();
    this._reindex();
    for (const it of [...inbox].sort((x, y) => x.id - y.id)) {
      let m;
      try { m = JSON.parse(it.text.slice(INBOX_TAG.length).trim()); } catch { continue; }
      if (m.v === 1) { m.op = "put"; m.replace = false; }
      else if (m.v !== 2) continue;
      try { this._applyOp(m, it.id); } catch { /* aviso inválido: ignora */ }
    }
    this._reindex();
  }

  _reindex() {
    this.byId = new Map();
    const walk = (n) => {
      this.byId.set(n.id, n);
      if (n !== this.root && n.name === undefined) n.name = this.name(n.enc);
      for (const ch of n.children) walk(ch);
    };
    walk(this.root);
  }

  _node(parent, enc, isDir, extra = {}) {
    const n = { id: this.fid--, parent: parent.id, enc, isDir, size: 0, mtime: Date.now() / 1000,
      parts: [], children: [], ...extra };
    n.name = this.name(enc);
    parent.children.push(n);
    this.byId.set(n.id, n);
    return n;
  }

  _resolve(segs) {
    let n = this.root;
    for (const s of segs) {
      if (!n || !n.isDir) return null;
      n = n.children.find((c) => c.enc === s) || null;
    }
    return n;
  }

  _ensureDirs(segs, mtime) {
    let dir = this.root;
    for (const seg of segs) {
      let child = dir.children.find((c) => c.enc === seg);
      if (!child) child = this._node(dir, seg, true, { mtime: mtime || Date.now() / 1000, pending: true });
      if (!child.isDir) return null;
      dir = child;
    }
    return dir;
  }

  _detach(n) {
    const p = this.byId.get(n.parent);
    if (p) p.children = p.children.filter((c) => c !== n);
  }

  /** Aplica no que o app mostra uma mudança ainda não incorporada pelo PC
   *  (mesmas regras do teledisco/inbox.py, inclusive "nunca sobrescrever"). */
  _applyOp(m, msgId) {
    if (m.op === "mkdir") { this._ensureDirs(m.path, m.mtime); return; }
    if (m.op === "delete") { const n = this._resolve(m.path); if (n && n !== this.root) this._detach(n); return; }
    if (m.op === "move") {
      const n = this._resolve(m.from);
      if (!n || n === this.root) return;
      const parent = this._ensureDirs(m.to.slice(0, -1), m.mtime);
      const enc = m.to[m.to.length - 1];
      if (!parent || parent.children.some((c) => c.enc === enc && c !== n)) return;
      for (let p = parent; p; p = this.byId.get(p.parent)) if (p === n) return;
      this._detach(n);
      n.parent = parent.id; n.enc = enc; n.name = this.name(enc); n.pending = true;
      parent.children.push(n);
      return;
    }
    if (m.op !== "put") return;
    const dir = this._ensureDirs(m.dir, m.mtime);
    if (!dir) return;
    const same = (c) => !c.isDir && JSON.stringify(c.parts) === JSON.stringify(m.parts);
    for (const enc of m.replace ? [m.name] : [m.name, m.alt]) {
      const ex = dir.children.find((c) => c.enc === enc);
      if (!ex) {
        this._node(dir, enc, false, { size: m.size, mtime: m.mtime, parts: m.parts, pending: true, manifestId: msgId });
        return;
      }
      if (same(ex)) return;
      if (m.replace && !ex.isDir) {
        Object.assign(ex, { size: m.size, mtime: m.mtime, parts: m.parts, pending: true });
        return;
      }
    }
  }

  async _sendOp(m) {
    m = { v: 2, mtime: Date.now() / 1000, ...m };
    const text = `${INBOX_TAG} ${JSON.stringify(m)}`;
    if (text.length > 4000) throw new Error("Caminho de pasta longo demais");
    const id = await this.store.sendText(text);
    this._applyOp(m, id);
    return id;
  }

  segs(n) { return this.pathOf(n).map((x) => x.enc); }

  /** Confere a senha: os nomes da raiz precisam decifrar. */
  checkPassword() {
    const sample = this.root.children.slice(0, 20);
    if (!sample.length) return true;
    return sample.filter((n) => n.name !== null).length >= Math.ceil(sample.length / 2);
  }

  list(dir) {
    return dir.children
      .filter((n) => n.name !== null)
      .sort((a, b) => (b.isDir - a.isDir) || a.name.localeCompare(b.name, "pt", { numeric: true }));
  }

  plainSize(n) { return n.isDir ? 0 : (n.size ? C.plainSize(n.size) : 0); }

  pathOf(n) {
    const out = [];
    for (let x = n; x && x !== this.root; x = this.byId.get(x.parent)) out.unshift(x);
    return out;
  }

  // ---------- leitura ----------
  async _readEnc(parts, off, len, signal) {
    const out = new Uint8Array(len);
    let o = 0, start = 0;
    for (const [msg, size] of parts) {
      const end = start + size;
      if (off < end && off + len > start) {
        const a = Math.max(off, start), b = Math.min(off + len, end);
        const data = await this.store.download(msg, a - start, b - a, signal);
        if (data.length !== b - a) throw new Error("O Telegram devolveu menos bytes que o esperado");
        out.set(data, a - off);
        o += data.length;
      }
      start = end;
    }
    if (o !== len) throw new Error("Arquivo incompleto no canal");
    return out;
  }

  /** Baixa e decifra o arquivo inteiro. onProgress(bytesDecifrados, total). */
  async readAll(n, onProgress, signal) {
    const total = this.plainSize(n);
    if (!n.size) return new Blob([]);
    const nonce = C.parseHeader(await this._readEnc(n.parts, 0, C.HEADER, signal));
    const nblocks = Math.ceil((n.size - C.HEADER) / C.EBLOCK);
    const groups = Math.ceil(nblocks / GROUP);
    const chunks = new Array(groups);
    let done = 0, next = 0;
    const worker = async () => {
      while (next < groups) {
        const g = next++;
        const b0 = g * GROUP, b1 = Math.min(nblocks, b0 + GROUP);
        const off = C.HEADER + b0 * C.EBLOCK;
        const end = Math.min(n.size, C.HEADER + b1 * C.EBLOCK);
        const enc = await this._readEnc(n.parts, off, end - off, signal);
        const plain = [];
        for (let b = b0; b < b1; b++) {
          const s = (b - b0) * C.EBLOCK;
          plain.push(C.decryptBlock(this.keys, nonce, b, enc.subarray(s, Math.min(s + C.EBLOCK, enc.length))));
        }
        chunks[g] = new Blob(plain);
        done += plain.reduce((a, p) => a + p.length, 0);
        onProgress?.(done, total);
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    return new Blob(chunks);
  }

  // ---------- envio ----------
  /** Escolhe um nome livre na pasta (como o Windows: "foto (2).jpg"). */
  freeName(dir, name) {
    const taken = new Set(dir.children.map((c) => c.name));
    if (!taken.has(name)) return name;
    const dot = name.lastIndexOf(".");
    const base = dot > 0 ? name.slice(0, dot) : name, ext = dot > 0 ? name.slice(dot) : "";
    for (let i = 2; ; i++) if (!taken.has(`${base} (${i})${ext}`)) return `${base} (${i})${ext}`;
  }

  checkName(dir, name, except) {
    name = (name || "").trim();
    if (!name || /[\\/:*?"<>|]/.test(name) || name === "." || name === "..") throw new Error("Nome inválido (não use / \\ : * ? \" < > |)");
    if (dir.children.some((c) => c.name === name && c !== except)) throw new Error("Já existe um item com esse nome aqui");
    return name;
  }

  async newFolder(dir, name) {
    name = this.checkName(dir, name);
    const segs = [...this.segs(dir), C.encryptName(this.keys, name)];
    await this._sendOp({ op: "mkdir", path: segs });
    return this._resolve(segs);
  }

  async rename(n, name) {
    const parent = this.byId.get(n.parent);
    name = this.checkName(parent, name, n);
    if (name === n.name) return n;
    await this._sendOp({ op: "move", from: this.segs(n), to: [...this.segs(parent), C.encryptName(this.keys, name)] });
    return n;
  }

  async move(n, dest) {
    for (let p = dest; p; p = this.byId.get(p.parent)) if (p === n) throw new Error("Não dá para mover uma pasta para dentro dela mesma");
    if (dest.id === n.parent) return n;
    const name = this.freeName(dest, n.name);
    await this._sendOp({ op: "move", from: this.segs(n), to: [...this.segs(dest), C.encryptName(this.keys, name)] });
    return n;
  }

  /** "Apagar" = mover para a Lixeira do TeleDisco (com data), nada some de vez. */
  async trash(n) {
    if (this.inTrash(n)) return this.deleteForever(n);
    const trashName = TRASH;
    let trash = this.root.children.find((c) => c.name === trashName && c.isDir);
    const tseg = trash ? trash.enc : C.encryptName(this.keys, trashName);
    if (!trash) await this._sendOp({ op: "mkdir", path: [tseg] });
    trash = this._resolve([tseg]);
    const d = new Date(), z = (x) => String(x).padStart(2, "0");
    const stamp = `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())} ${z(d.getHours())}h${z(d.getMinutes())}`;
    const dot = n.isDir ? -1 : n.name.lastIndexOf(".");
    const base = dot > 0 ? `${n.name.slice(0, dot)} (apagado ${stamp})${n.name.slice(dot)}` : `${n.name} (apagado ${stamp})`;
    const name = this.freeName(trash, base);
    await this._sendOp({ op: "move", from: this.segs(n), to: [tseg, C.encryptName(this.keys, name)] });
  }

  inTrash(n) {
    const top = this.pathOf(n)[0];
    return !!top && top.name === TRASH && top !== n;
  }

  async deleteForever(n) {
    await this._sendOp({ op: "delete", path: this.segs(n) });
  }

  /** Substitui o conteúdo de um arquivo (nova versão), mantendo nome e pasta. */
  replace(n, file, onProgress, signal) {
    return this.upload(this.byId.get(n.parent), file, onProgress, signal, n);
  }

  /** Envia um File do iPhone para a pasta `dir`. */
  async upload(dir, file, onProgress, signal, target) {
    const name = target ? target.name : this.freeName(dir, file.name || "arquivo");
    const dot = name.lastIndexOf(".");
    const stamp = new Date().toISOString().replace(/\D/g, "").slice(0, 14);
    const rnd = Math.random().toString(36).slice(2, 6);
    const alt = dot > 0 ? `${name.slice(0, dot)} (iPhone ${stamp}-${rnd})${name.slice(dot)}`
      : `${name} (iPhone ${stamp}-${rnd})`;
    const dirSegs = this.pathOf(dir).map((d) => d.enc);
    const id = crypto.randomUUID();
    const encSize = C.encryptedSize(file.size);
    const { header, nonce } = C.newHeader();

    // bytes cifrados [pos, pos+n) calculados sob demanda a partir do arquivo original
    const encRead = async (pos, n) => {
      const out = new Uint8Array(n);
      let o = 0;
      if (pos < C.HEADER) {
        const h = header.subarray(pos, Math.min(C.HEADER, pos + n));
        out.set(h, 0); o += h.length;
      }
      while (o < n) {
        const p = pos + o - C.HEADER;
        const b = Math.floor(p / C.EBLOCK), within = p % C.EBLOCK;
        const plain = new Uint8Array(await file.slice(b * C.BLOCK, (b + 1) * C.BLOCK).arrayBuffer());
        const eb = C.encryptBlock(this.keys, nonce, b, plain);
        const piece = eb.subarray(within, within + (n - o));
        out.set(piece, o); o += piece.length;
        if (!piece.length) throw new Error("O arquivo mudou durante o envio");
      }
      return out;
    };

    const parts = [];
    let sent = 0;
    try {
      for (let idx = 0, start = 0; start < encSize; idx++, start += PART) {
        const size = Math.min(PART, encSize - start);
        const msg = await this.store.uploadDocument(
          `${id}.${idx}`, size, (p, n) => encRead(start + p, n), `td:inbox.${id}.${idx}`,
          (k) => { sent += k; onProgress?.(sent, encSize); }, signal);
        parts.push([msg, size]);
      }
      await this._sendOp({ op: "put", id, dir: dirSegs, name: C.encryptName(this.keys, name),
        alt: C.encryptName(this.keys, alt), size: encSize, parts, replace: !!target });
      const node = target || dir.children.find((c) => c.name === name && !c.isDir);
      return node;
    } catch (e) {
      try { await this.store.deleteMessages(parts.map(([m]) => m)); } catch { /* fica órfão */ }
      throw e;
    }
  }
}

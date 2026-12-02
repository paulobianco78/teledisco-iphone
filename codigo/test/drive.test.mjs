import fs from "node:fs"; import { execFileSync } from "node:child_process";
import { Drive, setSqlDir } from "../src/drive.js"; import * as C from "../src/crypt.js"; 
setSqlDir("/home/user/tdweb/node_modules/sql.js/dist/");
const chan = "/tmp/e2e/chan";
class FakeStore {
  next() { const n = +fs.readFileSync(chan + "/next", "utf8"); fs.writeFileSync(chan + "/next", String(n + 1)); return n; }
  async download(m, off, len) { const fd = fs.openSync(`${chan}/${m}`, "r"); const b = Buffer.alloc(len); const r = fs.readSync(fd, b, 0, len, off); fs.closeSync(fd); return new Uint8Array(b.subarray(0, r)); }
  async uploadDocument(name, size, reader, caption, onBytes) {
    const m = this.next(); const parts = [];
    for (let p = 0; p < size; p += 512 * 1024) { const b = await reader(p, Math.min(512 * 1024, size - p)); parts.push(b); onBytes(b.length); }
    fs.writeFileSync(`${chan}/${m}`, Buffer.concat(parts)); return m;
  }
  async sendText(t) { const m = this.next(); fs.writeFileSync(`${chan}/${m}.txt`, t); return m; }
  async deleteMessages(ids) { for (const m of ids) fs.rmSync(`${chan}/${m}`, { force: true }); }
}
const inbox = () => fs.readdirSync(chan).filter((f) => f.endsWith(".txt")).map((f) => ({ id: +f.slice(0, -4), text: fs.readFileSync(`${chan}/${f}`, "utf8") }));
const keys = await C.deriveKeys("uma senha de teste longa");
const st = new FakeStore();
let d = new Drive(st, keys);
await d.load(fs.readFileSync(chan + "/snapshot.db"), inbox());
if (!d.checkPassword()) throw new Error("checkPassword");
const names = d.list(d.root).map((n) => n.name); console.log("raiz:", names);
const fotos = d.list(d.root).find((n) => n.name === "Fotos 2026");
const big = d.list(fotos).find((n) => n.name.startsWith("um nome"));
const blob = await d.readAll(big, () => {});
const orig = fs.readFileSync("/tmp/rct/plain/Fotos 2026/um nome bem comprido de arquivo que passa de dezesseis bytes.jpg");
if (!Buffer.from(await blob.arrayBuffer()).equals(orig)) throw new Error("readAll mismatch");
console.log("leitura ok (", orig.length, "bytes em várias partes )");
// senha errada
const bad = new Drive(st, await C.deriveKeys("outra senha qualquer!!"));
await bad.load(fs.readFileSync(chan + "/snapshot.db"), []); if (bad.checkPassword()) throw new Error("senha errada aceita");
// envio: nome repetido + pasta nova + vazio
const up1 = new File([orig], "a.txt"); // já existe "a.txt" -> vira "a (2).txt"
const n1 = await d.upload(d.root, up1, () => {});
const nova = d.newFolder(fotos, "Do iPhone");
const vid = new File([fs.readFileSync("/tmp/rct/plain/Fotos 2026/Férias/vídeo grande.bin")], "vídeo.mov");
await d.upload(nova, vid, () => {});
await d.upload(d.root, new File([], "vazio2.txt"), () => {});
console.log("enviados:", n1.name);
// iPhone vê os pendentes antes do PC importar
let d2 = new Drive(st, keys); await d2.load(fs.readFileSync(chan + "/snapshot.db"), inbox());
const f2 = d2.list(d2.root).find((n) => n.name === "Fotos 2026");
const pend = d2.list(d2.root).find((n) => n.name === "a (2).txt"); if (!pend?.pending) throw new Error("pendente não aparece");
if (!Buffer.from(await (await d2.readAll(pend)).arrayBuffer()).equals(orig)) throw new Error("pendente ilegível");
// PC importa
console.log(execFileSync("python3", ["/tmp/e2e/importer.py", chan]).toString().trim());
let d3 = new Drive(st, keys); await d3.load(fs.readFileSync(chan + "/snapshot.db"), inbox());
const f3 = d3.list(d3.root).find((n) => n.name === "Fotos 2026");
const imp = d3.list(d3.root).find((n) => n.name === "a (2).txt"); if (!imp || imp.pending) throw new Error("não importou");
const v3 = d3.list(d3.list(f3).find((n) => n.name === "Do iPhone")).find((n) => n.name === "vídeo.mov");
if (!Buffer.from(await (await d3.readAll(v3)).arrayBuffer()).equals(fs.readFileSync("/tmp/rct/plain/Fotos 2026/Férias/vídeo grande.bin"))) throw new Error("video");
if (d3.plainSize(d3.list(d3.root).find((n) => n.name === "vazio2.txt")) !== 0) throw new Error("vazio");
if (inbox().length) throw new Error("avisos não apagados");
// rclone também lê o arquivo enviado (montando os bytes como o servidor WebDAV faria)
const encV = Buffer.concat(v3.parts.map(([m]) => fs.readFileSync(`${chan}/${m}`)));
fs.mkdirSync("/tmp/rct/raw2/" + f3.enc + "/" + d3.list(f3).find((n) => n.name === "Do iPhone").enc, { recursive: true });
fs.writeFileSync(`/tmp/rct/raw2/${f3.enc}/${d3.list(f3).find((n) => n.name === "Do iPhone").enc}/${v3.enc}`, encV);
const out = execFileSync("rclone", ["cat", "tc2:Fotos 2026/Do iPhone/vídeo.mov"], { env: { ...process.env, RCLONE_CONFIG: "/tmp/rct/rclone.conf" }, maxBuffer: 1e8 });
if (!out.equals(fs.readFileSync("/tmp/rct/plain/Fotos 2026/Férias/vídeo grande.bin"))) throw new Error("rclone");
console.log("TUDO OK: leitura, senha errada, envio, pendentes visíveis, importação no PC, rclone lê o envio");

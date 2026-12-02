import * as esbuild from "esbuild"; import fs from "node:fs";
fs.rmSync("dist", { recursive: true, force: true }); fs.cpSync("public", "dist", { recursive: true });
fs.copyFileSync("node_modules/sql.js/dist/sql-wasm.wasm", "dist/sql-wasm.wasm");
const v = Date.now().toString(36);
await esbuild.build({
  entryPoints: ["src/app.js"], bundle: true, minify: true, format: "iife", target: ["safari15"],
  outfile: "dist/app.js", platform: "browser", define: { __VERSION__: JSON.stringify(v), global: "globalThis", "process.env.NODE_ENV": '"production"' },
  alias: { path: "path-browserify", os: "./src/shims/os.js", util: "./src/shims/util.js", fs: "./src/shims/empty.js", crypto: "./node_modules/telegram/crypto/crypto.js", net: "./src/shims/empty.js", tls: "./src/shims/empty.js", "node-localstorage": "./src/shims/empty.js", socks: "./src/shims/empty.js", constants: "./src/shims/empty.js", events: "events" },
  inject: ["./src/shims/process.js"], logLevel: "warning",
});
fs.writeFileSync("dist/index.html", fs.readFileSync("dist/index.html", "utf8").replace('src="app.js"', `src="app.js?v=${v}"`).replace('href="style.css"', `href="style.css?v=${v}"`));
console.log("ok", fs.statSync("dist/app.js").size);

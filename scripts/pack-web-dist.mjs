/** Repack a COPY of server.asar with a fresh web client and (optionally) a fresh server bundle. */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const [, , asarPath, distDir, outPath, serverDistDir] = process.argv;
if (!asarPath || !distDir || !outPath) {
  console.error(
    "usage: node pack-web-dist.mjs <original.asar> <apps/web/dist> <output.asar> [apps/server/dist]",
  );
  process.exit(1);
}

const SERVER_DIST = "apps/server/dist/";
const CLIENT = `${SERVER_DIST}client/`;
const HAS_SERVER = Boolean(serverDistDir);

const original = NodeFS.readFileSync(asarPath);
const jsonLen = original.readUInt32LE(12);
const oldHeader = JSON.parse(original.slice(16, 16 + jsonLen).toString("utf8"));
const dataStart = 16 + ((jsonLen + 3) & ~3);

const files = [];
const collect = (dir, prefix) => {
  for (const [name, v] of Object.entries(dir.files ?? {})) {
    const p = prefix + name;
    if (v.files) {
      collect(v, `${p}/`);
      continue;
    }
    // With a fresh server build, drop every old apps/server/dist entry so no stale hashed chunks survive.
    if (HAS_SERVER ? p.startsWith(SERVER_DIST) : p.startsWith(CLIENT)) continue;
    if (v.offset === undefined || v.size === undefined) {
      files.push({ p, data: null, v });
      continue;
    }
    const start = dataStart + Number(v.offset);
    files.push({ p, data: original.slice(start, start + Number(v.size)) });
  }
};
collect(oldHeader, "");

const addTree = (dir, prefix) => {
  for (const name of NodeFS.readdirSync(dir)) {
    if (prefix === SERVER_DIST && name === "client") continue;
    const abs = NodePath.join(dir, name);
    if (NodeFS.statSync(abs).isDirectory()) {
      addTree(abs, `${prefix}${name}/`);
    } else {
      files.push({ p: `${prefix}${name}`, data: NodeFS.readFileSync(abs) });
    }
  }
};
addTree(distDir, CLIENT);
if (HAS_SERVER) addTree(serverDistDir, SERVER_DIST);

const header = { files: {} };
const setEntry = (p, v) => {
  const parts = p.split("/");
  let node = header;
  for (let i = 0; i < parts.length - 1; i += 1) {
    node.files ??= {};
    node.files[parts[i]] ??= { files: {} };
    node = node.files[parts[i]];
  }
  node.files ??= {};
  node.files[parts.at(-1)] = v;
};

let offset = 0;
for (const f of files) {
  if (f.data === null) {
    setEntry(f.p, f.v);
    continue;
  }
  setEntry(f.p, { size: f.data.length, offset: String(offset) });
  offset += f.data.length + ((4 - (f.data.length % 4)) % 4);
}

const jsonBuf = Buffer.from(JSON.stringify(header), "utf8");
const paddedLen = (jsonBuf.length + 3) & ~3;
const padded = Buffer.alloc(paddedLen);
jsonBuf.copy(padded);
const headerPicklePayloadSize = 4 + paddedLen;
const head = Buffer.alloc(16);
head.writeUInt32LE(4, 0);
head.writeUInt32LE(4 + headerPicklePayloadSize, 4);
head.writeUInt32LE(headerPicklePayloadSize, 8);
head.writeUInt32LE(jsonBuf.length, 12);

const chunks = [head, padded];
for (const f of files) {
  if (f.data === null) continue;
  chunks.push(f.data);
  const pad = (4 - (f.data.length % 4)) % 4;
  if (pad) chunks.push(Buffer.alloc(pad));
}
NodeFS.writeFileSync(outPath, Buffer.concat(chunks));

const check = NodeFS.readFileSync(outPath);
const n = check.readUInt32LE(12);
const h = JSON.parse(check.slice(16, 16 + n).toString("utf8"));
const start = 16 + ((n + 3) & ~3);
const dist = h.files.apps.files.server.files.dist.files;
const c = dist.client.files;
const read = (v) =>
  check.slice(start + Number(v.offset), start + Number(v.offset) + Number(v.size)).toString("utf8");
const html = read(c["index.html"]);
const entry = (html.match(/src="\/assets\/[^"]+\.js"/g) || [])[0];
const badge = Object.keys(c.assets.files).filter(
  (k) => k.endsWith(".js") && read(c.assets.files[k]).includes("turn-token-stats"),
);
if (!html.includes("index-") || badge.length === 0) {
  throw new Error("verification failed: new client assets or badge missing");
}
if (!("bin.mjs" in dist)) {
  throw new Error("verification failed: server entry bin.mjs missing");
}
console.log(`OK  ${outPath}  (${(check.length / 1048576).toFixed(1)} MB)`);
console.log(`    index.html: ${c["index.html"].size}`);
console.log(`    assets: ${Object.keys(c.assets.files).length}`);
console.log(`    server dist entries: ${Object.keys(dist).length}`);
console.log(`    entry: ${entry}`);
console.log(`    badge chunks: ${badge.join(", ") || "NONE"}`);

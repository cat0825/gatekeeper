/**
 * SessionIndex —— 扫本机 agent session，只读文件头。
 *
 * 为什么只读头：列表屏要的字段（session id / cwd / 分支 / 起始时间）都在文件前部。
 * 实测全量 JSON.parse 574ms / 峰值 RSS 304.6 MB，只读头是数量级差距。
 *
 * 实测否决过一版「先 indexOf 关键字段再决定是否 parse」的预筛：1045ms，比全量 parse 还慢
 * 1.8 倍 —— lastIndexOf 逐关键字扫描的成本高于 V8 优化过的 JSON.parse。不要重做那个。
 *
 * 两种格式的头部结构实测差异很大，所以窗口和解析方式都分开：
 *   claude  逐行记录，cwd 出现在 p50 905 B / p95 1035 B / max 1189 B → 窗口 4 KB 足够
 *   codex   首行 session_meta 实测 p50 36 KB / p95 43 KB（塞了整段 base_instructions），
 *           但要的字段都在行首附近 → 窗口 2 KB + 正则抓字段，不 parse 整行
 */
import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

const HEAD_BYTES = { claude: 4096, codex: 2048 };

export const ROOTS = [
  { kind: "claude", dir: path.join(homedir(), ".claude", "projects") },
  { kind: "codex", dir: path.join(homedir(), ".codex") },
];

function listJsonl(dir, out = [], depth = 0) {
  if (depth > 4) return out;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) listJsonl(full, out, depth + 1);
    else if (entry.name.endsWith(".jsonl")) out.push(full);
  }
  return out;
}

function readHead(file, kind, size) {
  const want = Math.min(HEAD_BYTES[kind] ?? 4096, size);
  const buffer = Buffer.allocUnsafe(want);
  const fd = openSync(file, "r");
  let read;
  try {
    read = readSync(fd, buffer, 0, want, 0);
  } finally {
    closeSync(fd);
  }
  return { text: buffer.toString("utf8", 0, read), truncated: size > want };
}

const CODEX_FIELD = {
  sessionId: /"session_id"\s*:\s*"([^"]+)"/,
  cwd: /"cwd"\s*:\s*"((?:[^"\\]|\\.)*)"/,
  startedAt: /"timestamp"\s*:\s*"([^"]+)"/,
};

// 2026-06 之前的 codex 只写 "id"，没有 "session_id"（实测 24 个文件如此）。
// 文件名 rollout-<iso>-<uuid>.jsonl 里也带同一个 uuid，作为第二道兜底。
const CODEX_LEGACY_ID = /"id"\s*:\s*"([0-9a-f-]{16,})"/i;
const FILENAME_UUID = /-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i;

function codexMeta(text, file) {
  const meta = { sessionId: null, cwd: null, gitBranch: null, startedAt: null };
  if (!text.includes(`"session_meta"`)) return meta;
  for (const [key, pattern] of Object.entries(CODEX_FIELD)) {
    const match = pattern.exec(text);
    if (!match) continue;
    meta[key] = key === "cwd"
      ? match[1].replaceAll("\\/", "/").replaceAll('\\"', '"')
      : match[1];
  }
  meta.sessionId ??= CODEX_LEGACY_ID.exec(text)?.[1] ?? FILENAME_UUID.exec(file)?.[1] ?? null;
  return meta;
}

function claudeMeta(text, truncated) {
  const meta = { sessionId: null, cwd: null, gitBranch: null, startedAt: null };
  const lines = text.split("\n");
  if (truncated) lines.pop(); // 窗口末尾那行几乎肯定被切断
  for (const line of lines) {
    if (line.length < 2) continue;
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    meta.sessionId ??= record.sessionId ?? null;
    meta.cwd ??= record.cwd ?? null;
    meta.gitBranch ??= record.gitBranch ?? null;
    meta.startedAt ??= record.timestamp ?? null;
    if (meta.sessionId && meta.cwd && meta.startedAt) break;
  }
  return meta;
}

function entryFor(file, kind, stat) {
  const { text, truncated } = readHead(file, kind, stat.size);
  const meta = kind === "codex" ? codexMeta(text, file) : claudeMeta(text, truncated);
  return {
    path: file,
    kind,
    size: stat.size,
    mtimeMs: Math.round(stat.mtimeMs),
    ...meta,
  };
}

/**
 * @returns {{path:string, kind:string, size:number, mtimeMs:number,
 *            sessionId:string|null, cwd:string|null, gitBranch:string|null,
 *            startedAt:string|null}[]}
 */
export function buildIndex({ roots = ROOTS, minSize = 2048 } = {}) {
  const index = [];
  for (const { kind, dir } of roots) {
    for (const file of listJsonl(dir)) {
      let stat;
      try {
        stat = statSync(file);
      } catch {
        continue;
      }
      if (stat.size < minSize) continue;
      index.push(entryFor(file, kind, stat));
    }
  }
  index.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return index;
}

/** 只重读 mtime/size 变过的条目。 */
export function refreshIndex(previous, { roots = ROOTS, minSize = 2048 } = {}) {
  const cached = new Map(previous.map((entry) => [entry.path, entry]));
  const fresh = [];
  for (const { kind, dir } of roots) {
    for (const file of listJsonl(dir)) {
      let stat;
      try {
        stat = statSync(file);
      } catch {
        continue;
      }
      if (stat.size < minSize) continue;
      const hit = cached.get(file);
      if (hit && hit.size === stat.size && hit.mtimeMs === Math.round(stat.mtimeMs)) {
        fresh.push(hit);
        continue;
      }
      fresh.push(entryFor(file, kind, stat));
    }
  }
  fresh.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return fresh;
}

/**
 * 全量 cwd 索引 —— 只读头拿不到的那部分。
 *
 * 为什么需要：claude 的 cwd 是逐记录写的，agent 中途 cd 到别的仓库很常见（抽样 60 个
 * session，20 个的 cwd 不止一个值，最多 9 个）。只认首个 cwd 会把「在 A 仓库开场、
 * 后来去 B 仓库干活」的 session 整个漏掉 —— 实测 maka-agent-fork 和 cognitive-terrain
 * 就是这样显示 0 个 session 的。
 *
 * 为什么用 cwd 字段而不是全文子串：子串会把「提到过这个路径」也算进来。实测同一批
 * 语料，子串给 cognitive-terrain 报 58 个，cwd 字段只有 4 个 —— 前者混进了 prose 里
 * 出现的路径，不是真的在那里执行过命令。
 *
 * 成本：一次全文扫 596ms / 456.9 MB 读入，产出缓存 65.4 KB。所以结果落盘按
 * (size, mtimeMs) 复用，只有变过的文件重扫。
 */
const CWD_FIELD = /"(?:cwd|workdir)":"((?:[^"\\]|\\.)*)"/g;

// 单条记录里字段名到值的距离远小于这个数，用它做 chunk 间的重叠量，
// 保证被切在两个 chunk 边界上的字段仍能匹到。
const CARRY_BYTES = 512;
const CHUNK_BYTES = 1 << 20;
const scanBuffer = Buffer.allocUnsafe(CHUNK_BYTES);

/**
 * 分块扫一个文件里出现过的所有 cwd。
 *
 * 不用 readFileSync：整篇读进来实测峰值 RSS 475.8 MB（语料 174 MB，V8 的 UTF-16
 * 字符串加上 GC 未及回收的副本），分块读 179.6 MB 且更快（489ms vs 650ms），
 * 两者产出的 cwd 集合逐仓库计数完全一致。
 */
function cwdsOf(file) {
  let fd;
  try {
    fd = openSync(file, "r");
  } catch {
    return [];
  }
  const found = new Set();
  let carry = "";
  let position = 0;
  try {
    for (;;) {
      const bytes = readSync(fd, scanBuffer, 0, CHUNK_BYTES, position);
      if (bytes <= 0) break;
      position += bytes;
      const text = carry + scanBuffer.toString("utf8", 0, bytes);
      for (const match of text.matchAll(CWD_FIELD)) found.add(match[1]);
      carry = text.slice(-CARRY_BYTES);
    }
  } catch {
    // 读一半失败就用已经拿到的部分，缺一个 cwd 只会少匹到一个仓库，不至于崩
  } finally {
    closeSync(fd);
  }
  return [...found];
}

export const CWD_CACHE = path.join(homedir(), ".cache", "gatekeeper", "cwds.json");

/**
 * 给索引条目补 `cwds` 数组。缓存命中就不读文件。
 * @param {object[]} index buildIndex 的结果
 * @param {{cacheFile?:string, write?:boolean}} options
 */
export function attachCwds(index, { cacheFile = CWD_CACHE, write = true } = {}) {
  let cache = {};
  try {
    cache = JSON.parse(readFileSync(cacheFile, "utf8"));
  } catch {
    cache = {};
  }
  let scanned = 0;
  const next = {};
  for (const entry of index) {
    const hit = cache[entry.path];
    if (hit && hit.size === entry.size && hit.mtimeMs === entry.mtimeMs) {
      entry.cwds = hit.cwds;
    } else {
      entry.cwds = cwdsOf(entry.path);
      scanned += 1;
    }
    next[entry.path] = { size: entry.size, mtimeMs: entry.mtimeMs, cwds: entry.cwds };
  }
  if (write && scanned) {
    try {
      mkdirSync(path.dirname(cacheFile), { recursive: true });
      writeFileSync(cacheFile, JSON.stringify(next));
    } catch {
      // 缓存写不进去不影响正确性，下次重扫即可
    }
  }
  return { index, scanned };
}

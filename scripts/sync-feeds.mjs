import fs from "node:fs";
import path from "node:path";

const FEEDS_DIR = path.resolve("feeds");
fs.mkdirSync(FEEDS_DIR, { recursive: true });

const USER_AGENT = "ai-bench-public-feeds/1.0 (+https://github.com/dedarek/ai-bench-public-feeds)";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function fetchWithRetry(url, { timeoutMs = 25_000, retries = 2, baseDelayMs = 1500 } = {}) {
  let lastErr = null;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    if (attempt > 0) await sleep(baseDelayMs * attempt);
    try {
      const res = await fetch(url, {
        headers: { "User-Agent": USER_AGENT },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.status === 429 || res.status >= 500) {
        lastErr = new Error(`HTTP ${res.status}`);
        if (attempt < retries) continue;
      }
      return res;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr ?? new Error("fetch failed");
}

function writeIfNonEmpty(filePath, content) {
  fs.writeFileSync(filePath, content, "utf8");
}

async function syncDeepMindRss() {
  const url = "https://deepmind.google/blog/rss.xml";
  const res = await fetchWithRetry(url, { timeoutMs: 25_000, retries: 1 });
  if (!res.ok) {
    return { ok: false, status: res.status, error: `HTTP ${res.status}` };
  }
  const xml = await res.text();
  const hasRoot = /<(rss|feed)\b/i.test(xml);
  const hasEntries = /<(item|entry)\b/i.test(xml);
  if (!hasRoot || !hasEntries) {
    return { ok: false, status: res.status, error: "Invalid RSS/Atom XML payload" };
  }
  writeIfNonEmpty(path.join(FEEDS_DIR, "deepmind-rss.xml"), xml);
  const itemCount = (xml.match(/<(item|entry)\b/gi) || []).length;
  return { ok: true, status: res.status, count: itemCount, bytes: Buffer.byteLength(xml, "utf8") };
}

function normalizeArenaRow(row) {
  const rating = typeof row.rating === "number" && Number.isFinite(row.rating) ? row.rating : null;
  if (rating === null || rating <= 0) return null;
  return {
    model_name: typeof row.model_name === "string" ? row.model_name : null,
    organization: typeof row.organization === "string" ? row.organization : null,
    license: typeof row.license === "string" ? row.license : null,
    rating: Math.round(rating * 100) / 100,
    rank: typeof row.rank === "number" && Number.isFinite(row.rank) ? row.rank : null,
    vote_count: typeof row.vote_count === "number" && Number.isFinite(row.vote_count) ? row.vote_count : null,
    leaderboard_publish_date:
      typeof row.leaderboard_publish_date === "string" ? row.leaderboard_publish_date : null,
  };
}

function formatMarkdownTable(rows, publishDate, totalCount) {
  const top = rows.slice(0, 60);
  const lines = [
    "# LMArena Official Text Leaderboard (Overall)",
    "",
    `> Source: \`lmarena-ai/leaderboard-dataset\` (HF datasets-server) | Publish Date: ${publishDate ?? "unknown"} | Total Models: ${totalCount}`,
    "",
    "| # | Model | Org | License | Elo | Votes |",
    "|---:|:---|:---|:---|---:|---:|",
  ];
  for (const r of top) {
    const rank = r.rank ?? "-";
    const name = String(r.model_name ?? "-").replace(/\|/g, "\\|");
    const org = String(r.organization ?? "-").replace(/\|/g, "\\|");
    const lic = String(r.license ?? "-").replace(/\|/g, "\\|");
    const rating = typeof r.rating === "number" ? r.rating.toFixed(1) : "-";
    const votes = typeof r.vote_count === "number" ? r.vote_count.toLocaleString("en-US") : "-";
    lines.push(`| ${rank} | ${name} | ${org} | ${lic} | ${rating} | ${votes} |`);
  }
  lines.push("");
  return lines.join("\n");
}

async function syncLmarenaText() {
  const offsets = [0, 100, 200, 300];
  const rows = [];
  let publishDate = null;
  let lastStatus = 0;

  for (const offset of offsets) {
    if (offset > 0) await sleep(800);
    const url = `https://datasets-server.huggingface.co/rows?dataset=lmarena-ai/leaderboard-dataset&config=text&split=latest&offset=${offset}&length=100`;
    const res = await fetchWithRetry(url, { timeoutMs: 25_000, retries: 2, baseDelayMs: 2000 });
    lastStatus = res.status;
    if (!res.ok) {
      if (offset === 0) {
        return { ok: false, status: res.status, error: `HTTP ${res.status} at offset 0` };
      }
      break;
    }
    const parsed = await res.json();
    const pageRows = Array.isArray(parsed.rows) ? parsed.rows : [];
    if (pageRows.length === 0) break;
    for (const entry of pageRows) {
      const r = entry?.row;
      if (!r) continue;
      if (r.category && String(r.category).toLowerCase() !== "overall") continue;
      if (!publishDate && typeof r.leaderboard_publish_date === "string") {
        publishDate = r.leaderboard_publish_date;
      }
      const norm = normalizeArenaRow(r);
      if (norm) rows.push(norm);
    }
    if (pageRows.length < 100) break;
  }

  rows.sort((a, b) => (a.rank ?? 9999) - (b.rank ?? 9999) || (b.rating ?? 0) - (a.rating ?? 0));

  if (rows.length < 20) {
    return {
      ok: false,
      status: lastStatus,
      count: rows.length,
      error: `Too few valid rows (${rows.length} < 20); keeping previous snapshot`,
    };
  }

  const nowIso = new Date().toISOString();
  const payload = {
    updated_at: nowIso,
    publish_date: publishDate,
    population_size: rows.length,
    source_url: "https://huggingface.co/datasets/lmarena-ai/leaderboard-dataset",
    upstream_api: "https://datasets-server.huggingface.co/rows?dataset=lmarena-ai/leaderboard-dataset&config=text&split=latest",
    rows,
  };
  writeIfNonEmpty(path.join(FEEDS_DIR, "lmarena-text-latest.json"), JSON.stringify(payload, null, 2) + "\n");
  writeIfNonEmpty(path.join(FEEDS_DIR, "lmarena-radar.md"), formatMarkdownTable(rows, publishDate, rows.length));
  return { ok: true, status: lastStatus, count: rows.length, publish_date: publishDate };
}

async function syncLmarenaSubboards() {
  const configs = ["vision", "code", "agent"];
  const summary = { updated_at: new Date().toISOString(), boards: {} };
  for (const cfg of configs) {
    await sleep(800);
    const url = `https://datasets-server.huggingface.co/rows?dataset=lmarena-ai/leaderboard-dataset&config=${cfg}&split=latest&offset=0&length=30`;
    try {
      const res = await fetchWithRetry(url, { timeoutMs: 20_000, retries: 1, baseDelayMs: 1500 });
      if (!res.ok) {
        summary.boards[cfg] = { ok: false, status: res.status };
        continue;
      }
      const parsed = await res.json();
      const rows = (Array.isArray(parsed.rows) ? parsed.rows : [])
        .map((e) => e?.row)
        .filter((r) => r && (!r.category || String(r.category).toLowerCase() === "overall"))
        .map(normalizeArenaRow)
        .filter(Boolean)
        .slice(0, 20);
      summary.boards[cfg] = {
        ok: rows.length > 0,
        status: res.status,
        publish_date: rows[0]?.leaderboard_publish_date ?? null,
        count: rows.length,
        top: rows,
      };
    } catch (err) {
      summary.boards[cfg] = { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }
  const anyOk = Object.values(summary.boards).some((b) => b.ok);
  if (anyOk) {
    writeIfNonEmpty(path.join(FEEDS_DIR, "lmarena-subboards-summary.json"), JSON.stringify(summary, null, 2) + "\n");
  }
  return { ok: anyOk, boards: Object.fromEntries(Object.entries(summary.boards).map(([k, v]) => [k, { ok: v.ok, count: v.count ?? 0, status: v.status ?? 0 }])) };
}

async function main() {
  const manifest = {
    last_sync_at: new Date().toISOString(),
    feeds: {},
  };

  try {
    manifest.feeds.deepmind_rss = await syncDeepMindRss();
  } catch (err) {
    manifest.feeds.deepmind_rss = { ok: false, error: err instanceof Error ? err.message : String(err) };
  }

  try {
    manifest.feeds.lmarena_text = await syncLmarenaText();
  } catch (err) {
    manifest.feeds.lmarena_text = { ok: false, error: err instanceof Error ? err.message : String(err) };
  }

  try {
    manifest.feeds.lmarena_subboards = await syncLmarenaSubboards();
  } catch (err) {
    manifest.feeds.lmarena_subboards = { ok: false, error: err instanceof Error ? err.message : String(err) };
  }

  writeIfNonEmpty(path.join(FEEDS_DIR, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  console.log(JSON.stringify(manifest, null, 2));

  if (!manifest.feeds.deepmind_rss.ok && !manifest.feeds.lmarena_text.ok) {
    process.exitCode = 1;
  }
}

await main();

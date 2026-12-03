// Docs Agent: answers questions about a product from its documentation, with three NVIDIA Nemotron models.
// Retrieval: Nemotron embeddings over DOCS_URL. Answer: Nemotron Lightning, streamed. Input check: Nemotron Safety
// Guard. No dependencies: Node's own http server and fetch. With no settings it is Kilby's own docs agent.
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const PORT = Number(process.env.PORT || 8080);
const API = (process.env.NVIDIA_API_BASE || "https://integrate.api.nvidia.com/v1").replace(/\/$/, "");
const KEY = process.env.NVIDIA_API_KEY || "";
// DOCS_URL: one or more addresses (commas or spaces) of the documentation, as Markdown, plain text or an llms-full.txt.
const DOCS_URLS = (process.env.DOCS_URL || "https://onkilby.com/llms-full.txt").split(/[\s,]+/).filter(Boolean).slice(0, 10);
// SUBJECT: what the documentation is about, as people call it ("Acme"). SUBJECT_ABOUT: one line saying what it is.
const SUBJECT = (process.env.SUBJECT || "Kilby").trim().slice(0, 60);
const IS_KILBY = !process.env.SUBJECT && !process.env.DOCS_URL;
const ABOUT = (process.env.SUBJECT_ABOUT || (IS_KILBY ? "a platform to run web services, workers, cron jobs and Postgres databases" : "")).trim().slice(0, 300);
// SUGGESTIONS: up to four questions for the first screen, separated by "|".
const SUGGESTIONS = (process.env.SUGGESTIONS || "").split("|").map((x) => x.trim()).filter(Boolean).slice(0, 4);
const MAX_DOC_BYTES = 8 << 20, MAX_PASSAGES = 3000;
const escHtml = (t) => t.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
// The page carries the subject and the settings it needs, so it never shows another product's name first.
const PAGE = Buffer.from(
  fs.readFileSync(path.join(__dirname, "public", "index.html"), "utf8")
    .replaceAll("{{SUBJECT}}", escHtml(SUBJECT))
    .replace("/*AGENT*/", "window.AGENT=" + JSON.stringify({ subject: SUBJECT, kilby: IS_KILBY, suggestions: SUGGESTIONS }).replace(/</g, "\\u003c") + ";"),
);
const MODELS = {
  chat: process.env.CHAT_MODEL || "nvidia/nemotron-3.5-lightning-30b-a3b",
  embed: process.env.EMBED_MODEL || "nvidia/nemotron-3.5-embed-1b",
  safety: process.env.SAFETY_MODEL || "nvidia/llama-3.1-nemotron-safety-guard-8b-v3",
};

let chunks = []; // {title, url, text, vec}
let titles = []; // the distinct page titles, for the first screen's suggestions
let indexState = "starting";

async function nv(pathname, body, timeoutMs = 60000) {
  const res = await fetch(API + pathname, {
    method: "POST",
    headers: { Authorization: `Bearer ${KEY}`, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`NVIDIA API ${pathname} answered ${res.status}`);
  return res.json();
}

// pieces cuts one page's text into passages of about 1,500 characters, at paragraph ends.
function pieces(title, url, body, out) {
  let part = "";
  for (const para of body.split(/\n\n+/)) {
    const p = para.length > 4000 ? para.slice(0, 4000) : para;
    if (part && part.length + p.length > 1500) {
      out.push({ title, url, text: part });
      part = "";
    }
    part += (part ? "\n\n" : "") + p;
  }
  if (part.trim()) out.push({ title, url, text: part });
}

// plain turns an HTML page into text: good enough to read documentation, not a browser.
function plain(html) {
  return html
    .replace(/<(script|style|nav|footer|svg)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (m, n, t) => `\n\n${"#".repeat(Number(n))} ${t.replace(/<[^>]+>/g, "").trim()}\n\n`)
    .replace(/<(p|div|li|tr|br|section|article|pre)[^>]*>/gi, "\n\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ").replace(/\n\s*\n\s*\n+/g, "\n\n");
}

// split reads a document. An llms-full.txt (pages separated by "---", each with a "Source: <address>" line) keeps
// each page's own address; anything else is one page at its address, cut at its headings.
function split(text, from) {
  const out = [];
  if (/^Source: \S+/m.test(text) && /\n---\n/.test(text)) {
    for (const section of text.split(/\n---\n/)) {
      const url = (section.match(/^Source: (\S+)/m) || [])[1];
      if (!url) continue;
      const title = ((section.match(/^# (.+)$/m) || [])[1] || url).trim();
      pieces(title, url.replace(/\.md$/, ""), section.replace(/^Source: .*$/m, "").trim(), out);
    }
    return out;
  }
  if (/^\s*<(!doctype|html)/i.test(text)) text = plain(text);
  let title = ((text.match(/^#{1,2} (.+)$/m) || [])[1] || new URL(from).hostname).trim(), body = "";
  for (const line of text.split("\n")) {
    const h = line.match(/^#{1,2} (.+)$/);
    if (h) {
      if (body.trim()) pieces(title, from, body.trim(), out);
      title = h[1].trim().slice(0, 120);
      body = "";
    } else body += line + "\n";
  }
  if (body.trim()) pieces(title, from, body.trim(), out);
  return out;
}

async function download(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(30000), redirect: "follow", headers: { Accept: "text/markdown, text/plain, text/html;q=0.8" } });
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_DOC_BYTES) throw new Error(`${url} is larger than 8 MB`);
  return buf.toString("utf8");
}

function norm(v) {
  let s = 0;
  for (const x of v) s += x * x;
  s = Math.sqrt(s) || 1;
  return Float32Array.from(v, (x) => x / s);
}

async function embed(texts, type) {
  const d = await nv("/embeddings", { model: MODELS.embed, input: texts, input_type: type, encoding_format: "float", truncate: "END" });
  return d.data.sort((a, b) => a.index - b.index).map((e) => norm(e.embedding));
}

async function buildIndex() {
  let parts = [];
  for (const url of DOCS_URLS) {
    indexState = `reading ${new URL(url).hostname}`;
    parts.push(...split(await download(url), url));
  }
  if (!parts.length) throw new Error("the documentation is empty");
  if (parts.length > MAX_PASSAGES) parts = parts.slice(0, MAX_PASSAGES);
  const text = (p) => `${p.title}\n\n${p.text}`;
  let skipped = 0;
  for (let i = 0; i < parts.length; i += 32) {
    const batch = parts.slice(i, i + 32);
    try {
      const vecs = await embed(batch.map(text), "passage");
      batch.forEach((p, j) => (p.vec = vecs[j]));
    } catch (e) {
      // NVIDIA's API screens what it embeds; a passage it refuses (the acceptable use policy names what is not
      // allowed) is left out, one at a time, and the rest of the batch is indexed.
      for (const p of batch) {
        try {
          [p.vec] = await embed([text(p)], "passage");
        } catch {
          skipped++;
        }
      }
    }
    indexState = `indexing ${Math.min(i + 32, parts.length)}/${parts.length}`;
  }
  chunks = parts.filter((p) => p.vec);
  indexState = "ready";
  titles = [...new Set(chunks.map((c) => c.title))];
  console.log(`indexed ${chunks.length} passages of ${DOCS_URLS.join(", ")} (${skipped} left out by the API's screening)`);
}

function top(q, k) {
  return chunks
    .map((c) => {
      let s = 0;
      for (let i = 0; i < q.length; i++) s += q[i] * c.vec[i];
      return { c, s };
    })
    .sort((a, b) => b.s - a.s)
    .slice(0, k);
}

async function safetyOf(question) {
  const t0 = Date.now();
  // Temperature 0: a verdict must not depend on chance (2026-12-03, "¿Cómo conecto Claude a Kilby?" was once flagged
  // at the API's default temperature, and always "safe" at 0).
  const d = await nv("/chat/completions", { model: MODELS.safety, messages: [{ role: "user", content: question }], max_tokens: 60, temperature: 0, top_p: 1 }, 30000);
  const verdict = d.choices?.[0]?.message?.content || "";
  return { unsafe: verdict.toLowerCase().includes('"unsafe"'), verdict, ms: Date.now() - t0 };
}

// /api/ask waits for both. The page asks /api/answer and /api/safety at once, shows the answer as soon as it comes
// and takes it back if Nemotron Safety Guard flags the question.
async function ask(question) {
  const t0 = Date.now();
  const safety = safetyOf(question);
  const answer = answerOf(question, t0);
  const [s, a] = await Promise.all([safety, answer]);
  if (s.unsafe) {
    return { answer: `I can only help with questions about ${SUBJECT}, and this one was flagged by Nemotron Safety Guard.`, sources: [], flagged: true, ms: { safety: s.ms } };
  }
  return { ...a, ms: { safety: s.ms, ...a.ms } };
}

async function answerOf(question, t1) {
  const [qv] = await embed([question], "query");
  const hits = top(qv, 5);
  const t2 = Date.now();
  const context = hits.map((h, i) => `[${i + 1}] ${h.c.title} (${h.c.url})\n${h.c.text}`).join("\n\n");
  const chat = await nv("/chat/completions", {
    model: MODELS.chat,
    messages: [
      {
        role: "system",
        content:
          `You answer questions about ${SUBJECT}${ABOUT ? ", " + ABOUT : ""}. ` +
          "Use only the documentation passages given. Be concise and concrete. If the passages do not answer, say so. " +
          "Answer in the language of the question. Cite passages as [1], [2].",
      },
      { role: "user", content: `Documentation passages:\n\n${context}\n\nQuestion: ${question}` },
    ],
    max_tokens: 700,
    temperature: 0.2,
    chat_template_kwargs: { enable_thinking: false },
  }, 90000);
  const t3 = Date.now();
  const seen = new Set();
  const sources = hits
    .map((h) => ({ title: h.c.title, url: h.c.url }))
    .filter((s) => !seen.has(s.url) && seen.add(s.url));
  return { answer: chat.choices?.[0]?.message?.content || "", sources, flagged: false, ms: { retrieve: t2 - t1, answer: t3 - t2 } };
}

// --- Streaming chat (Server-Sent Events) -------------------------------------------------------------------------
// POST /api/chat {question, history}: the answer comes token by token. Events: sources (what was retrieved), token
// (a piece of the answer), safety (Nemotron Safety Guard's verdict, in parallel), flagged (the answer is withdrawn),
// done (timings), error.
const SYSTEM =
  `You answer questions about ${SUBJECT}${ABOUT ? ", " + ABOUT : ""}. ` +
  "Use only the documentation passages given. Be concise and concrete, and use short Markdown (lists, `code`) when it helps. " +
  "If the passages do not answer, say so. Answer in the language of the question. " +
  "Cite a passage right after the sentence it supports, as [1] or [2][3]; never list citations together at the end.";

function cleanHistory(h) {
  if (!Array.isArray(h)) return [];
  return h
    .filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
    .slice(-6)
    .map((m) => ({ role: m.role, content: m.content.slice(0, 2000) }));
}

async function chatStream(req, res, question, history) {
  res.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache, no-transform",
    "x-accel-buffering": "no",
    connection: "keep-alive",
  });
  const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const ctl = new AbortController();
  let closed = false;
  req.on("close", () => { closed = true; ctl.abort(); });
  const t0 = Date.now();

  const safety = safetyOf(question)
    .then((s) => {
      if (closed) return s;
      send("safety", { unsafe: s.unsafe, ms: s.ms, verdict: s.verdict });
      if (s.unsafe) {
        send("flagged", { message: `I can only help with questions about ${SUBJECT}, and this one was flagged by Nemotron Safety Guard.` });
        ctl.abort();
      }
      return s;
    })
    .catch(() => (closed ? null : send("safety", { unsafe: false, ms: Date.now() - t0, error: true })));

  try {
    const lastUser = [...history].reverse().find((m) => m.role === "user");
    const [qv] = await embed([lastUser ? `${lastUser.content}\n${question}` : question], "query");
    const hits = top(qv, 5);
    const t1 = Date.now();
    const seen = new Set();
    const sources = hits.map((h) => ({ title: h.c.title, url: h.c.url })).filter((x) => !seen.has(x.url) && seen.add(x.url));
    // passages are numbered as the model sees them ([1] to [5]); sources are the distinct pages among them.
    send("sources", { sources, passages: hits.map((h, i) => ({ n: i + 1, title: h.c.title, url: h.c.url })), ms: t1 - t0 });
    const context = hits.map((h, i) => `[${i + 1}] ${h.c.title} (${h.c.url})\n${h.c.text}`).join("\n\n");
    const r = await fetch(API + "/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${KEY}`, "Content-Type": "application/json", Accept: "text/event-stream" },
      body: JSON.stringify({
        model: MODELS.chat,
        messages: [{ role: "system", content: SYSTEM }, ...history, { role: "user", content: `Documentation passages:\n\n${context}\n\nQuestion: ${question}` }],
        max_tokens: 900,
        temperature: 0.2,
        stream: true,
        stream_options: { include_usage: true },
        chat_template_kwargs: { enable_thinking: false },
      }),
      signal: ctl.signal,
    });
    if (!r.ok) throw new Error(`NVIDIA API answered ${r.status}`);
    let first = 0, tokens = 0, buf = "";
    const dec = new TextDecoder();
    for await (const chunk of r.body) {
      buf += dec.decode(chunk, { stream: true });
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (payload === "[DONE]") continue;
        let d;
        try { d = JSON.parse(payload); } catch { continue; }
        const t = d.choices?.[0]?.delta?.content;
        if (t) {
          if (!first) first = Date.now();
          send("token", { t });
        }
        if (d.usage?.completion_tokens) tokens = d.usage.completion_tokens;
      }
    }
    const end = Date.now();
    const gen = first ? (end - first) / 1000 : 0;
    send("done", { retrieve_ms: t1 - t0, ttft_ms: first ? first - t0 : null, total_ms: end - t0, tokens, tps: tokens && gen > 0 ? Math.round(tokens / gen) : null, model: MODELS.chat });
    await safety;
  } catch (e) {
    if (!closed && e.name !== "AbortError") send("error", { message: "The NVIDIA API did not answer. Try again." });
    if (e.name !== "AbortError") console.error("chat:", e.message);
  }
  if (!closed) res.end();
}

// A small brake per address, so a public demo cannot spend the key.
const hits = new Map();
function allowed(ip) {
  const now = Date.now();
  const list = (hits.get(ip) || []).filter((t) => now - t < 60000);
  if (list.length >= 16) return false;
  list.push(now);
  hits.set(ip, list);
  return true;
}

function send(res, status, obj) {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(obj));
}

const server = http.createServer(async (req, res) => {
  if (req.method === "GET" && req.url === "/healthz") return send(res, 200, { ok: true, index: indexState });
  if (req.method === "GET" && (req.url === "/" || req.url.startsWith("/?"))) {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "x-content-type-options": "nosniff" });
    return res.end(PAGE);
  }
  if (req.method === "GET" && req.url === "/api/info") {
    const suggestions = SUGGESTIONS.length ? SUGGESTIONS : IS_KILBY ? [] : titles.slice(0, 4).map((t) => `Tell me about ${t}`);
    return send(res, 200, { subject: SUBJECT, kilby: IS_KILBY, suggestions, models: MODELS, index: indexState, passages: chunks.length,
      docs: [...new Set(DOCS_URLS.map((u) => new URL(u).hostname))] });
  }
  if (req.method === "POST" && ["/api/ask", "/api/answer", "/api/safety", "/api/chat"].includes(req.url)) {
    const ip = (req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").split(",")[0].trim();
    if (!allowed(ip)) return send(res, 429, { error: "Too many questions in a minute. Wait a moment." });
    if (indexState !== "ready") return send(res, 503, { error: `The documentation is still being indexed (${indexState}).` });
    let raw = "";
    for await (const c of req) {
      raw += c;
      if (raw.length > 20000) return send(res, 413, { error: "The question is too long." });
    }
    let q = "", history = [];
    try {
      const body = JSON.parse(raw);
      q = String(body.question || "").trim();
      history = cleanHistory(body.history);
    } catch {
      return send(res, 400, { error: "Send JSON: {\"question\": \"…\"}" });
    }
    if (!q || q.length > 500) return send(res, 400, { error: "Ask a question of 1 to 500 characters." });
    try {
      if (req.url === "/api/chat") return await chatStream(req, res, q, history);
      if (req.url === "/api/safety") return send(res, 200, await safetyOf(q));
      if (req.url === "/api/answer") return send(res, 200, { ...(await answerOf(q, Date.now())), models: MODELS });
      return send(res, 200, { ...(await ask(q)), models: MODELS });
    } catch (e) {
      console.error("ask:", e.message);
      return send(res, 502, { error: "The NVIDIA API did not answer in time. Try again." });
    }
  }
  send(res, 404, { error: "Not found" });
});

server.listen(PORT, () => console.log(`kilby-nemotron-demo listening on port ${PORT}`));
if (!KEY) {
  indexState = "no NVIDIA_API_KEY set";
  console.error("NVIDIA_API_KEY is not set");
} else {
  buildIndex().catch((e) => {
    indexState = "index failed: " + e.message;
    console.error(indexState);
  });
}

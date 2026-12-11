#!/usr/bin/env node
// AI Wrapped: reads your local Claude Code, Codex, Antigravity and OpenCode history and builds a
// Wrapped-style story page with one story per tool. Everything stays on this computer.
//
//   node wrapped.mjs [--year 2026] [--name Alex] [--chat <claude.ai export .zip or folder>] [--out <dir>] [--no-open]
//
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { execSync, spawn } from 'node:child_process';
import { scanChatExport } from './chat-export.mjs';
import { scanCodex } from './codex.mjs';
import { scanAntigravity } from './antigravity.mjs';
import { scanOpencode } from './opencode.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SKILL = path.resolve(HERE, '..');

// ---------- args ----------
const argv = process.argv.slice(2);
const arg = (name, def) => { const i = argv.indexOf('--' + name); return i === -1 ? def : (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : true); };
const YEAR = Number(arg('year', new Date().getFullYear()));
const OPEN = !argv.includes('--no-open');
const CHAT = (v => (v && v !== true ? String(v) : null))(arg('chat', null));
const OUT_DIR = path.resolve(String(arg('out', path.join(os.homedir(), 'ai-wrapped'))));
// Read every Claude config dir on this machine: CLAUDE_CONFIG_DIR (one or more, separated by the OS path delimiter),
// ~/.claude, and any ~/.claude-* siblings (multiple accounts), then merge them.
const CLAUDE_DIRS = (() => {
  const home = os.homedir();
  const cands = (process.env.CLAUDE_CONFIG_DIR || '').split(path.delimiter).filter(Boolean);
  cands.push(path.join(home, '.claude'));
  try { for (const e of fs.readdirSync(home, { withFileTypes: true })) if (e.isDirectory() && /^\.claude-/.test(e.name)) cands.push(path.join(home, e.name)); } catch {}
  const seen = new Set(), out = [];
  for (const d of cands) {
    let real; try { real = fs.realpathSync(d); } catch { continue; }
    if (seen.has(real)) continue; seen.add(real);
    if (fs.existsSync(path.join(real, 'projects')) || fs.existsSync(path.join(real, 'history.jsonl'))) out.push(real);
  }
  return out;
})();
const log = (...a) => process.stderr.write(a.join(' ') + '\n');

// ---------- find transcripts ----------
const projectsDirs = CLAUDE_DIRS.map(d => path.join(d, 'projects')).filter(p => fs.existsSync(p));
function walk(dir, out) {
  let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith('.jsonl')) {
      try { const st = fs.statSync(p); if (new Date(st.mtimeMs).getFullYear() >= YEAR) out.push({ p, size: st.size }); } catch {}
    }
  }
  return out;
}
// Same project folder name across config dirs goes into one group; the same session file is read once.
const byProject = new Map(), seenFiles = new Set();
for (const projectsDir of projectsDirs) {
  for (const d of fs.readdirSync(projectsDir, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    const files = walk(path.join(projectsDir, d.name), []).filter(f => { const k = d.name + '/' + path.relative(path.join(projectsDir, d.name), f.p); if (seenFiles.has(k)) return false; seenFiles.add(k); return true; });
    if (files.length) (byProject.get(d.name) || byProject.set(d.name, []).get(d.name)).push(...files);
  }
}
const groups = [...byProject.values()].map(files => ({ files, size: files.reduce((a, f) => a + f.size, 0) }));
const totalFiles = groups.reduce((a, g) => a + g.files.length, 0);
const totalBytes = groups.reduce((a, g) => a + g.size, 0);
if (totalFiles) log(`AI Wrapped ${YEAR}: Claude Code, reading ${totalFiles} session files (${(totalBytes / 1e9).toFixed(2)} GB) from ${projectsDirs.join(', ')}`);

// ---------- scan in parallel (one project folder never splits across workers) ----------
const nWorkers = Math.max(1, Math.min(8, (os.cpus()?.length || 2) - 1, groups.length));
const buckets = Array.from({ length: nWorkers }, () => ({ files: [], size: 0 }));
groups.sort((a, b) => b.size - a.size);
for (const g of groups) { const b = buckets.reduce((m, x) => (x.size < m.size ? x : m)); b.files.push(...g.files.map(f => f.p)); b.size += g.size; }

const t0 = Date.now();
let doneFiles = 0, lastPct = 0;
const wall = new Uint8Array(367 * 1440);
const parts = await Promise.all(buckets.filter(b => b.files.length).map(b => new Promise((resolve, reject) => {
  const w = new Worker(path.join(HERE, 'scan-worker.mjs'), { workerData: { files: b.files, year: YEAR } });
  w.on('message', m => {
    if (m.progress) {
      doneFiles++;
      const pct = Math.floor((doneFiles / totalFiles) * 10) * 10;
      if (pct > lastPct) { lastPct = pct; log(`  ${pct}%`); }
    } else if (m.done) { for (let i = 0; i < wall.length; i++) wall[i] |= m.minuteMap[i]; resolve(m.done); }
  });
  w.on('error', reject);
})));
if (totalFiles) log(`  scanned in ${((Date.now() - t0) / 1000).toFixed(1)}s`);

// ---------- merge ----------
function mergeAgg(acc, p) {
  for (const [k, v] of Object.entries(p)) {
    if (typeof v === 'number') acc[k] = (acc[k] || 0) + v;
    else if (Array.isArray(v) && k === 'sessions') acc[k] = (acc[k] || []).concat(v);
    else if (Array.isArray(v)) acc[k] = (acc[k] || new Array(v.length).fill(0)).map((x, i) => x + v[i]);
    else if (k === 'firstPrompt') { if (v && (!acc[k] || v.ts < acc[k].ts)) acc[k] = v; }
    else if (k === 'longestPrompt') { if (v && (!acc[k] || v.words > acc[k].words)) acc[k] = v; }
    else if (v && typeof v === 'object') {
      acc[k] ||= {};
      for (const [kk, vv] of Object.entries(v)) {
        if (typeof vv === 'number') acc[k][kk] = (acc[k][kk] || 0) + vv;
        else { const t = (acc[k][kk] ||= {}); for (const [a, b] of Object.entries(vv)) t[a] = (t[a] || 0) + b; }
      }
    }
  }
  return acc;
}
const A = parts.reduce(mergeAgg, {});
A.hours ||= new Array(24).fill(0); A.weekdays ||= new Array(7).fill(0);
A.prompts ||= 0; A.sessions ||= []; A.days ||= {}; A.models ||= {};

// ---------- older activity Claude Code keeps outside transcripts ----------
// history.jsonl (typed prompts) and stats-cache.json (/stats daily totals) often reach further back.
const pad = n => (n < 10 ? '0' + n : '' + n);
const dayKey = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const transcriptDays = new Set(Object.keys(A.days).filter(k => A.days[k].prompts || A.days[k].msgs));
let extraDays = 0, extraPrompts = 0;
for (const CLAUDE_DIR of CLAUDE_DIRS) try {
  const lines = fs.readFileSync(path.join(CLAUDE_DIR, 'history.jsonl'), 'utf8').split('\n');
  for (const l of lines) {
    if (!l) continue;
    let o; try { o = JSON.parse(l); } catch { continue; }
    const d = new Date(o.timestamp);
    if (d.getFullYear() !== YEAR) continue;
    const k = dayKey(d);
    if (transcriptDays.has(k)) continue;
    const t = String(o.display || '').trim();
    if (!t) continue;
    const dd = (A.days[k] ||= { prompts: 0, msgs: 0, minutes: 0, tokens: 0, sessions: 0, history: true });
    dd.prompts++; A.prompts++; extraPrompts++;
    A.hours[d.getHours()]++; A.weekdays[d.getDay()]++;
    if (!A.firstPrompt || d.getTime() < A.firstPrompt.ts) A.firstPrompt = { ts: d.getTime(), text: t.replace(/\s+/g, ' ').slice(0, 160), project: o.project ? path.basename(o.project) : null };
  }
} catch {}
for (const CLAUDE_DIR of CLAUDE_DIRS) try {
  const sc = JSON.parse(fs.readFileSync(path.join(CLAUDE_DIR, 'stats-cache.json'), 'utf8'));
  for (const a of sc.dailyActivity || []) {
    if (!a.date?.startsWith(String(YEAR)) || transcriptDays.has(a.date)) continue;
    const dd = (A.days[a.date] ||= { prompts: 0, msgs: 0, minutes: 0, tokens: 0, sessions: 0, history: true });
    if (!dd.sessions && a.sessionCount) { dd.sessions = a.sessionCount; A.extraSessions = (A.extraSessions || 0) + a.sessionCount; }
    if (!dd.msgs && a.messageCount) dd.msgs = Math.round(a.messageCount / 2);
  }
} catch {}
for (const k of Object.keys(A.days)) if (!transcriptDays.has(k)) extraDays++;
// Claude Code coverage, before chats fill in the rest of the year.
const codeDayKeys = Object.keys(A.days).filter(k => A.days[k].prompts || A.days[k].msgs).sort();

// ---------- claude.ai chat export (optional) ----------
let chat = null;
if (CHAT) {
  try {
    const t1 = Date.now();
    const r = scanChatExport(CHAT, YEAR);
    if (!r.chat.conversations) {
      // The file was read but nothing in it was usable: say why instead of building an empty chat slide.
      const sn = r.seen, yrs = Object.keys(sn.years).sort().reverse();
      if (!sn.conversations) log(`\nThe chat export has no conversations in it.`);
      else if (!sn.inYear && yrs.length) log(`\nThe chat export has ${sn.conversations.toLocaleString()} chats, but none from ${YEAR}. It has chats from ${yrs.join(', ')}. Try --year ${yrs[0]}.`);
      else {
        log(`\nThe chat export has ${sn.conversations.toLocaleString()} chats and ${sn.messages.toLocaleString()} messages, but none could be read as your prompts. The export format may have changed.`);
        log(`  chat fields: ${(sn.convKeys || []).join(', ') || 'none'}`);
        log(`  message fields: ${(sn.msgKeys || []).join(', ') || 'none'}`);
      }
      throw new Error('nothing to add from it');
    }
    mergeAgg(A, r.agg);
    for (let i = 0; i < wall.length; i++) wall[i] |= r.minuteMap[i];
    chat = r.chat;
    log(`  chat export: ${chat.conversations.toLocaleString()} chats from ${YEAR} read in ${((Date.now() - t1) / 1000).toFixed(1)}s`);
  } catch (e) {
    log(`\nCouldn't read the chat export: ${e.message}`);
    log('Continuing without it.');
  }
}

// ---------- other agents ----------
const sources = [];
if (A.prompts) sources.push({ id: 'claude', label: 'Claude Code', agent: 'Claude', A, wall, chat, extraDays, codeDayKeys, files: totalFiles, benchmark: true });
for (const [id, label, agent, scan] of [
  ['codex', 'Codex', 'Codex', scanCodex], ['antigravity', 'Antigravity', 'Antigravity', scanAntigravity], ['opencode', 'OpenCode', 'OpenCode', scanOpencode],
]) {
  const t1 = Date.now();
  let r; try { r = await scan(YEAR); } catch (e) { r = { error: e.message }; }
  if (!r) continue;
  if (r.error) { log(`  ${label}: skipped (${r.error})`); continue; }
  if (!r.A.prompts) { log(`  ${label}: no prompts in ${YEAR}`); continue; }
  log(`  ${label}: ${r.A.sessions.length} sessions, ${r.A.prompts} prompts, read in ${((Date.now() - t1) / 1000).toFixed(1)}s`);
  const days = Object.keys(r.A.days).filter(k => r.A.days[k].prompts || r.A.days[k].msgs).sort();
  sources.push({ id, label, agent, A: r.A, wall: r.minuteMap, codeDayKeys: days, files: r.files });
}
if (!sources.length) {
  log(`\nNo Claude Code, Codex, Antigravity or OpenCode history from ${YEAR} was found on this computer, so there's nothing to wrap yet.`);
  log(`Older years: add --year ${YEAR - 1}.`);
  process.exit(2);
}
if (sources.length > 1) {
  const all = sources.reduce((acc, s) => mergeAgg(acc, structuredClone(s.A)), {});
  const allWall = new Uint8Array(367 * 1440);
  for (const s of sources) for (let i = 0; i < allWall.length; i++) allWall[i] |= s.wall[i];
  const days = Object.keys(all.days).filter(k => all.days[k].prompts || all.days[k].msgs).sort();
  sources.push({ id: 'all', label: 'Tất cả', agent: 'AI', A: all, wall: allWall, codeDayKeys: days, files: sources.reduce((a, s) => a + (s.files || 0), 0) });
}

const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
// ---------- name ----------
let name = arg('name', null);
if (!name || name === true) {
  try { name = execSync('git config --global user.name', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim().split(/\s+/)[0]; } catch {}
  if (!name) { try { name = os.userInfo().username; } catch { name = 'You'; } }
  name = cap(String(name));
}

// ---------- models & prices ----------
const BRAND = { gpt: 'GPT', glm: 'GLM', deepseek: 'DeepSeek', qwen: 'Qwen', grok: 'Grok', gemini: 'Gemini', llama: 'Llama', kimi: 'Kimi', minimax: 'MiniMax' };
// Model ids differ per agent ("openai/gpt-5.5", "claude-opus-4-6", "Gemini 3.8 Flash"); returns { family, ver, name }.
function prettyModel(raw) {
  let id = String(raw).split('/').pop().replace(/^cc-/, '').replace(/-(fast|free|preview|contributor)$/g, '');
  if (/\s/.test(id)) {
    if (!/^claude/i.test(id)) return { family: modelFamily(id.toLowerCase()), ver: 0, name: id };
    id = id.toLowerCase().replace(/\s+/g, '-');
  }
  const s = id.replace(/^claude-/, '').replace(/-\d{8}$/, '').replace(/\[.*\]$/, '');
  let m = s.match(/^(opus|sonnet|haiku|fable|mythos)-(\d+)(?:[-.](\d{1,2}))?(?:-|$)/);
  if (m) return { family: m[1], ver: Number(m[2] + '.' + (m[3] || 0)), name: `${cap(m[1])} ${m[2]}${m[3] ? '.' + m[3] : ''}` };
  m = s.match(/^(\d+)(?:-(\d))?-(opus|sonnet|haiku)/);
  if (m) return { family: m[3], ver: Number(m[1] + '.' + (m[2] || 0)), name: `${cap(m[3])} ${m[1]}${m[2] ? '.' + m[2] : ''}` };
  m = id.match(/^gpt-?(\d+(?:\.\d+)?)(.*)$/i);
  if (m) return { family: /mini|nano/.test(m[2]) ? 'gpt-mini' : 'gpt', ver: Number(m[1]), name: `GPT-${m[1]}${m[2].split('-').filter(Boolean).map(w => ' ' + cap(w)).join('')}` };
  const name = id.split('-').filter(Boolean).map(w => { const b = w.match(/^([a-z]+)(.*)$/i); return b && BRAND[b[1].toLowerCase()] ? BRAND[b[1].toLowerCase()] + b[2] : /^v\d/.test(w) ? w.toUpperCase() : cap(w); }).join(' ');
  return { family: modelFamily(id.toLowerCase()), ver: 0, name };
}
function modelFamily(id) {
  if (/free/.test(id)) return 'free';
  if (/gemini|orchestrator|^model \d/.test(id)) return /flash|lite/.test(id) ? 'gemini-flash' : 'gemini';
  for (const f of ['deepseek', 'glm', 'grok', 'muse', 'longcat']) if (id.includes(f)) return f;
  if (id.includes('qwen')) return /max/.test(id) ? 'qwen-max' : /flash/.test(id) ? 'qwen-flash' : 'qwen';
  return 'other';
}
// USD per million tokens: [input, output, cache read]. Cache writes are billed at 1.25x input.
// Claude: Anthropic list prices. Other vendors: their published list prices for the closest public tier
// (GPT-5, Gemini 2.5 Flash/Pro, DeepSeek V3.2, Qwen3, GLM-4.5, Grok 4); newer tiers without a public price reuse them.
function price(family, v) {
  switch (family) {
    case 'fable': case 'mythos': return v >= 5.2 ? [8, 40, 0.2] : v >= 5.1 ? [10, 50, 0.25] : [10, 50, 1];
    case 'opus': return v >= 5.5 ? [4, 20, 0.2] : v >= 4.5 ? [5, 25, 0.5] : [15, 75, 1.5];
    case 'sonnet': return v >= 5.5 ? [2, 10, 0.1] : v >= 5 ? [2, 10, 0.2] : [3, 15, 0.3];
    case 'haiku': return v >= 5.5 ? [0.1, 0.5, 0.01] : v >= 4.5 ? [1, 5, 0.1] : v >= 3.5 ? [0.8, 4, 0.08] : [0.25, 1.25, 0.03];
    case 'gpt': return [1.25, 10, 0.125];
    case 'gpt-mini': return [0.25, 2, 0.025];
    case 'gemini': return [1.25, 10, 0.31];
    case 'gemini-flash': return [0.3, 2.5, 0.075];
    case 'deepseek': return [0.28, 0.42, 0.028];
    case 'qwen-max': return [1.2, 6, 0.24];
    case 'qwen': return [0.4, 1.2, 0.08];
    case 'qwen-flash': return [0.05, 0.4, 0.01];
    case 'glm': return [0.6, 2.2, 0.11];
    case 'grok': return [3, 15, 0.75];
    case 'muse': case 'longcat': case 'free': return [0, 0, 0];
    default: return [1, 4, 0.1];
  }
}

// ---------- per-tool summary ----------
function summarize(src) {
  const { A, wall, chat = null, extraDays = 0, codeDayKeys = [], agent } = src;
  const totalFiles = src.files || 0;
  // ---------- models & value ----------
  const modelRows = {};
  let usd = 0, tokIn = 0, tokOut = 0, tokCR = 0, tokCW = 0;
  for (const [id, m] of Object.entries(A.models)) {
    const pm = prettyModel(id);
    const [pi, po, pr] = price(pm.family, pm.ver);
    // OpenCode records what each reply actually cost; use that when present.
    const cost = m.usd > 0 ? m.usd : (m.input * pi + m.output * po + m.cacheRead * pr + m.cacheWrite * pi * 1.25) / 1e6;
    usd += cost; tokIn += m.input; tokOut += m.output; tokCR += m.cacheRead; tokCW += m.cacheWrite;
    const r = (modelRows[pm.name] ||= { name: pm.name, family: pm.family, msgs: 0, tokens: 0, output: 0, usd: 0 });
    r.msgs += m.msgs; r.tokens += m.input + m.output + m.cacheRead + m.cacheWrite; r.output += m.output; r.usd += cost;
  }
  const totalMsgs = Object.values(modelRows).reduce((a, r) => a + r.msgs, 0) || 1;
  const models = Object.values(modelRows).sort((a, b) => b.msgs - a.msgs)
    .map(r => ({ ...r, share: r.msgs / totalMsgs, usd: Math.round(r.usd) }));

  // ---------- days, streaks, time ----------
  const activeDayKeys = Object.keys(A.days).filter(k => A.days[k].prompts || A.days[k].msgs).sort();
  let longest = 0, run = 0, prev = null, longestEnd = null;
  for (const k of activeDayKeys) {
    const d = new Date(k + 'T12:00:00');
    run = prev && Math.round((d - prev) / 864e5) === 1 ? run + 1 : 1;
    if (run > longest) { longest = run; longestEnd = k; }
    prev = d;
  }
  const activeMinutes = A.sessions.reduce((a, s) => a + s.activeMin, 0); // Claude-time, parallel sessions add up
  let wallMinutes = 0; const wallByDay = {};
  const Y0 = new Date(YEAR, 0, 1).getTime();
  for (let i = 0; i < wall.length; i++) if (wall[i]) { wallMinutes++; const k = dayKey(new Date(Y0 + i * 60000)); wallByDay[k] = (wallByDay[k] || 0) + 1; }
  const tokenDays = activeDayKeys.filter(k => A.days[k].tokens > 0).length || 1;
  const biggest = activeDayKeys.reduce((b, k) => (!b || A.days[k].prompts > A.days[b].prompts ? k : b), null);
  const sessionsMain = A.sessions.filter(s => s.prompts > 0);
  const longestSession = sessionsMain.reduce((b, s) => (!b || s.activeMin > b.activeMin ? s : b), null);
  const sortedLens = sessionsMain.map(s => s.activeMin).sort((a, b) => a - b);
  const medianSession = sortedLens.length ? sortedLens[Math.floor(sortedLens.length / 2)] : 0;

  // ---------- projects, use cases, tools ----------
  const projMap = {};
  for (const s of sessionsMain) {
    const name = s.project || 'unknown';
    const p = (projMap[name] ||= { name, minutes: 0, sessions: 0, prompts: 0 });
    p.minutes += s.activeMin; p.sessions++; p.prompts += s.prompts;
  }
  const projects = Object.values(projMap).filter(p => p.name !== 'unknown').sort((a, b) => b.minutes - a.minutes || b.prompts - a.prompts);
  const caseMap = {};
  for (const s of sessionsMain) { const c = (caseMap[s.cat] ||= { name: s.cat, sessions: 0, prompts: 0 }); c.sessions++; c.prompts += s.prompts; }
  const caseTotal = sessionsMain.reduce((a, s) => a + s.prompts, 0) || 1;
  const useCases = Object.values(caseMap).sort((a, b) => b.prompts - a.prompts).map(c => ({ ...c, share: c.prompts / caseTotal }));
  const top = (o, n = 10) => Object.entries(o || {}).sort((a, b) => b[1] - a[1]).slice(0, n).map(([name, count]) => ({ name, count }));
  const toolTotal = Object.values(A.tools || {}).reduce((a, b) => a + b, 0);
  const langTotal = Object.values(A.langs || {}).reduce((a, b) => a + b, 0) || 1;
  const langs = top(A.langs, 8).map(l => ({ ...l, share: l.count / langTotal }));

  // ---------- percentile (estimate) ----------
  // Benchmark: Anthropic's Claude Code cost docs say the average is about $13 per developer per
  // active day, under $30 for 90% of users. Modeled as a log-normal with median $8.33, sigma 1.0.
  function phi(z) { const t = 1 / (1 + 0.2316419 * Math.abs(z)); const d = 0.3989423 * Math.exp(-z * z / 2); const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274)))); return z > 0 ? 1 - p : p; }
  const perDay = usd / tokenDays;
  const topRaw = perDay > 0 ? (1 - phi((Math.log(perDay) - Math.log(8.33)) / 1.0)) * 100 : 100;
  const BUCKETS = [0.01, 0.1, 0.5, 1, 2, 3, 5, 10, 15, 20, 25, 30, 40, 50];
  const topPct = src.benchmark ? BUCKETS.find(b => topRaw <= b) ?? null : null; // the benchmark is Claude Code's own

  // ---------- personality ----------
  const T = A.tools || {};
  const builds = (T.Edit || 0) + (T.Write || 0) + (T.MultiEdit || 0) + (T.NotebookEdit || 0);
  const reads = (T.Read || 0) + (T.Grep || 0) + (T.Glob || 0) + (T.WebFetch || 0) + (T.WebSearch || 0) + (T.LS || 0);
  const hoursTotal = A.hours.reduce((a, b) => a + b, 0) || 1;
  const share = (from, to) => { let n = 0; for (let h = from; h !== to; h = (h + 1) % 24) n += A.hours[h]; return n / hoursTotal; };
  const sessionsN = Math.max(1, sessionsMain.length);
  const activeDaysN = Math.max(1, activeDayKeys.length);
  const clamp = x => Math.max(0, Math.min(1, x));
  const caseShare = name => (caseMap[name]?.prompts || 0) / caseTotal;
  const traits = {
    build: builds / Math.max(1, builds + reads),
    night: share(21, 4),
    early: share(5, 10),
    delegate: clamp((A.subagentsSpawned || 0) / sessionsN / 3),
    marathon: clamp(medianSession / 90),
    polite: clamp(((A.please || 0) + (A.thanks || 0)) / Math.max(1, A.prompts) / 0.25),
    toolsmith: clamp((((T.Skill || 0) + (T.MCP || 0)) / Math.max(1, toolTotal)) / 0.08 + (A.slashPrompts || 0) / Math.max(1, A.prompts) * 2),
    shipper: clamp((A.gitCommits || 0) / activeDaysN / 3),
    research: reads / Math.max(1, builds + reads),
    variety: clamp(projects.length / 25),
    speed: clamp(sessionsN / activeDaysN / 8),
  };
  const ARCHETYPES = [
    { key: 'architect', name: 'Kiến Trúc Sư', score: traits.build * 0.6 + traits.marathon * 0.4, colors: ['#FF6B35', '#FFD23F'],
      tagline: 'Bạn đến để xây, và bạn đã xây rất nhiều.', desc: 'Phần lớn thời gian với Claude bạn dành để tạo ra thứ mới: file mới, chỉnh sửa lớn, cả hệ thống. Bạn nghĩ bằng bản thiết kế và để Claude đặt từng viên gạch.' },
    { key: 'owl', name: 'Cú Đêm', score: traits.night * 1.6, colors: ['#5B2EFF', '#00E5FF'],
      tagline: 'Ý tưởng hay nhất của bạn đến sau khi trời tối.', desc: 'Phần lớn prompt của bạn được gửi sau 9 giờ tối. Khi mọi người đã ngủ, bạn và Claude vẫn đang ship.' },
    { key: 'lark', name: 'Chim Sớm', score: traits.early * 1.4, colors: ['#FFB703', '#FF5D8F'],
      tagline: 'Cà phê, rồi Claude.', desc: 'Bạn làm xong việc quan trọng trước khi hầu hết mọi người mở laptop. Buổi sáng là lúc phép màu xảy ra.' },
    { key: 'delegator', name: 'Nhà Giao Việc', score: traits.delegate * 1.1, colors: ['#00C2A8', '#B4FF39'],
      tagline: 'Sao phải làm một mình khi có thể điều hành cả đội?', desc: 'Bạn tạo subagent như một quản lý có ngân sách tuyển dụng vô hạn. Bạn điều hành Claude như một đội ngũ, không phải một cuộc chat.' },
    { key: 'shipper', name: 'Thợ Ship', score: traits.shipper, colors: ['#FF3D71', '#FFC93C'],
      tagline: 'Chưa commit thì coi như chưa làm.', desc: 'Các phiên của bạn kết thúc bằng commit. Bạn coi Claude là đồng đội phải đưa sản phẩm ra ngoài.' },
    { key: 'toolsmith', name: 'Thợ Rèn Công Cụ', score: traits.toolsmith * 0.9, colors: ['#7B2FF7', '#F72585'],
      tagline: 'Bạn tạo ra công cụ để tạo ra mọi thứ.', desc: 'Skill, slash command và connector vận hành quy trình của bạn. Bạn đã biến Claude thành cỗ máy riêng của mình.' },
    { key: 'marathoner', name: 'Vận Động Viên Marathon', score: traits.marathon * 0.85, colors: ['#0EAD69', '#3BCEAC'],
      tagline: 'Bạn không mở phiên. Bạn dọn vào ở luôn.', desc: 'Các phiên của bạn dài và sâu. Đã cầm một vấn đề lên là bạn bám tới khi xong.' },
    { key: 'speedrunner', name: 'Tay Đua Tốc Độ', score: (1 - traits.marathon) * 0.45 + traits.speed * 0.45, colors: ['#FF006E', '#3A86FF'],
      tagline: 'Vào, xong, tiếp.', desc: 'Rất nhiều phiên ngắn và gọn. Bạn biết chính xác mình muốn gì, yêu cầu, rồi đi tiếp.' },
    { key: 'wordsmith', name: 'Thợ Chữ', score: caseShare('Writing & content') * 1.8, colors: ['#E63946', '#F1FAEE'],
      tagline: 'Bàn phím của bạn có giọng nói.', desc: 'Kịch bản, bài đăng, email và dàn ý. Claude là bạn viết hơn là bạn code của bạn.' },
    { key: 'detective', name: 'Thám Tử', score: caseShare('Fixing bugs') * 1.8 + traits.research * 0.15, colors: ['#2EC4B6', '#CBF3F0'],
      tagline: 'Không bug nào sống sót qua tay bạn.', desc: 'Cả năm bạn săn lùng cái gì hỏng và vì sao. Thông báo lỗi không làm bạn sợ. Chúng chỉ cho bạn chỗ cần tìm.' },
    { key: 'explorer', name: 'Nhà Thám Hiểm', score: traits.variety * 0.6 + traits.research * 0.3, colors: ['#FB8500', '#8ECAE6'],
      tagline: 'Chớp mắt một cái là có dự án mới.', desc: 'Bạn nhảy qua nhiều dự án hơn số người khác chạm tới cả sự nghiệp. Tò mò là hệ điều hành của bạn.' },
    { key: 'diplomat', name: 'Nhà Ngoại Giao', score: traits.polite * 0.8, colors: ['#FF8FAB', '#FFE5EC'],
      tagline: 'Lịch sự, kể cả với máy.', desc: 'Bạn nói please và cảm ơn nhiều hơn hầu hết mọi người. Khi AI lên nắm quyền, bạn nằm trong danh sách an toàn.' },
  ];
  const persona = ARCHETYPES.reduce((b, a) => (a.score > b.score ? a : b));
  const runnerUp = ARCHETYPES.filter(a => a !== persona).reduce((b, a) => (a.score > b.score ? a : b));
  const peakH = A.hours.indexOf(Math.max(...A.hours));
  const code = [
    traits.build >= 0.3 ? 'B' : 'R',
    (A.subagentsSpawned || 0) / sessionsN >= 0.5 ? 'D' : 'S',
    peakH >= 18 || peakH < 4 ? 'O' : 'L',
    medianSession >= 20 ? 'M' : 'Q',
  ].join('');
  const codeLegend = {
    B: ['Xây dựng', 'Bạn viết nhiều hơn đọc.'], R: ['Đọc hiểu', 'Bạn tìm hiểu trước khi động vào.'],
    D: ['Giao việc', 'Bạn giao việc cho subagent.'], S: ['Solo', 'Bạn và Claude, một kèm một.'],
    O: ['Cú đêm', 'Bạn sung nhất về khuya.'], L: peakH < 10 ? ['Chim sớm', 'Bạn sung nhất buổi sáng.'] : ['Ban ngày', 'Bạn sung nhất trong giờ hành chính.'],
    M: ['Marathon', 'Phiên dài và sâu.'], Q: ['Nhanh gọn', 'Phiên ngắn, gọn.'],
  };

  // ---------- assemble ----------
  const heat = {};
  for (const k of activeDayKeys) heat[k] = A.days[k].prompts || Math.max(1, Math.round((A.days[k].msgs || 0) / 4));
  const peakHour = A.hours.indexOf(Math.max(...A.hours));
  const fmtHour = h => `${h}:00`;
  const clockLabel = peakHour >= 21 || peakHour < 4 ? 'Cú Đêm' : peakHour < 10 ? 'Chim Sớm' : peakHour < 13 ? 'Thợ Xây Buổi Sáng' : peakHour < 18 ? 'Chiến Binh Buổi Chiều' : 'Thợ Ship Buổi Tối';
  const firstDay = activeDayKeys[0] || null;
  const yearStart = `${YEAR}-01-01`;
  const codeFirstDay = codeDayKeys[0] || null;
  const coverageGap = codeFirstDay ? Math.round((new Date(codeFirstDay) - new Date(yearStart)) / 864e5) : 0;

  const data = {
    version: 1, year: YEAR, name, generatedAt: new Date().toISOString(),
    coverage: { firstDay, lastDay: activeDayKeys.at(-1) || null, codeFirstDay, partial: coverageGap > 20, fromHistoryDays: extraDays, files: totalFiles, chat: !!chat },
    totals: {
      sessions: sessionsMain.length + (A.extraSessions || 0), prompts: A.prompts || 0, replies: A.assistantTurns || 0,
      activeHours: Math.round(wallMinutes / 60), minutes: Math.round(wallMinutes), claudeHours: Math.round(activeMinutes / 60), activeDays: activeDayKeys.length, longestStreak: longest, streakEnd: longestEnd,
      tokens: tokIn + tokOut + tokCR + tokCW, input: tokIn, output: tokOut, cacheRead: tokCR, cacheWrite: tokCW,
      claudeWords: A.claudeWords || 0, promptWords: A.promptWords || 0, linesWritten: A.linesWritten || 0,
      filesTouched: A.filesTouched || 0, subagents: A.subagentsSpawned || 0, commits: A.gitCommits || 0, pushes: A.gitPushes || 0,
      webSearches: A.webSearches || 0, webFetches: A.webFetches || 0, toolCalls: toolTotal, projects: projects.length,
      versions: Object.keys(A.versions || {}).length, medianSessionMin: medianSession,
      chats: chat?.conversations || 0, codeSessions: sessionsMain.filter(s => s.entry !== 'claude.ai').length,
    },
    chat,
    value: { usd: Math.round(usd), perActiveDay: Math.round(perDay * 100) / 100, topPct, benchmark: 'Anthropic: about $13 per developer per active day, under $30 for 90% of users' },
    models: models.slice(0, 6),
    projects: projects.slice(0, 5).map(p => ({ name: p.name, hours: Math.round(p.minutes / 6) / 10, sessions: p.sessions, prompts: p.prompts })),
    skills: top(A.skills, 5), slash: top(A.slash, 5), tools: top(A.tools, 8),
    mcp: top(Object.fromEntries(Object.entries(A.mcp || {}).filter(([k]) => !/^[0-9a-f]{8}-[0-9a-f]{4}/i.test(k))), 5), agentTypes: top(A.agentTypes, 5),
    langs, useCases: useCases.slice(0, 8),
    clock: { hours: A.hours, peakHour, peakLabel: fmtHour(peakHour), label: clockLabel }, weekdays: A.weekdays,
    heat,
    biggestDay: biggest ? { date: biggest, prompts: A.days[biggest].prompts, hours: Math.round((wallByDay[biggest] || 0) / 6) / 10, claudeHours: Math.round(A.days[biggest].minutes / 6) / 10, sessions: A.days[biggest].sessions } : null,
    longestSession: longestSession ? { project: longestSession.project, minutes: longestSession.activeMin, date: dayKey(new Date(longestSession.start)), prompts: longestSession.prompts } : null,
    receipts: {
      absolutelyRight: A.absolutelyRight || 0, greatQuestion: A.greatQuestion || 0, please: A.please || 0, thanks: A.thanks || 0,
      sorry: A.sorry || 0, swears: A.swears || 0, pushback: A.pushback || 0, interrupts: A.interrupts || 0, allCaps: A.allCaps || 0,
      questions: A.questions || 0, wow: A.wow || 0,
    },
    firstPrompt: A.firstPrompt ? { date: dayKey(new Date(A.firstPrompt.ts)), text: A.firstPrompt.text, project: A.firstPrompt.project } : null,
    entrypoints: A.entrypoints || {},
    personality: { key: persona.key, name: persona.name, tagline: persona.tagline, desc: persona.desc.replaceAll('Claude', agent), colors: persona.colors, runnerUp: runnerUp.name,
      code, legend: code.split('').map(c => ({ letter: c, word: codeLegend[c][0], line: codeLegend[c][1].replaceAll('Claude', agent) })),
      traits: [
        { label: 'Xây dựng', value: traits.build }, { label: 'Cú đêm', value: traits.night },
        { label: 'Giao việc', value: traits.delegate }, { label: 'Marathon', value: traits.marathon },
      ] },
  };

  return data;
}

// ---------- render ----------
const stories = sources.map(src => ({ id: src.id, label: src.label, agent: src.agent, ...summarize(src) }));
const data = { version: 2, year: YEAR, name, generatedAt: new Date().toISOString(), tools: stories };
fs.mkdirSync(OUT_DIR, { recursive: true });
const jsonPath = path.join(OUT_DIR, `ai-wrapped-${YEAR}.json`);
fs.writeFileSync(jsonPath, JSON.stringify(data, null, 2));
const tpl = fs.readFileSync(path.join(SKILL, 'assets', 'template.html'), 'utf8');
const html = tpl.replace('/*__WRAPPED_DATA__*/null', JSON.stringify(data).replace(/</g, '\\u003c'));
const htmlPath = path.join(OUT_DIR, `ai-wrapped-${YEAR}.html`);
fs.writeFileSync(htmlPath, html);

log('');
for (const st of stories) {
  const t = st.totals;
  log(`${st.label}: ${t.prompts.toLocaleString()} prompts, ${t.activeHours.toLocaleString()} hours, ${t.activeDays} active days, top model ${st.models[0]?.name || 'n/a'}, personality ${st.personality.name}.`);
  if (st.chat) log(`  Claude app: ${st.chat.conversations.toLocaleString()} chats, ${st.chat.messages.toLocaleString()} messages, ${st.chat.artifacts} artifacts.`);
  if (st.id === 'claude' && st.coverage.partial) log(`  Note: your Claude Code history starts ${st.coverage.codeFirstDay}. Claude Code deletes transcripts after 30 days unless cleanupPeriodDays is raised.`);
}
console.log(htmlPath);

if (OPEN) {
  try {
    if (process.platform === 'win32') spawn('cmd', ['/c', 'start', '', htmlPath], { detached: true, stdio: 'ignore' }).unref();
    else if (process.platform === 'darwin') spawn('open', [htmlPath], { detached: true, stdio: 'ignore' }).unref();
    else spawn('xdg-open', [htmlPath], { detached: true, stdio: 'ignore' }).unref();
  } catch {}
}

// AI Wrapped: helpers shared by every history reader (Claude Code, claude.ai export, Codex, Antigravity, OpenCode).

export const GAP_CAP_MS = 10 * 60 * 1000; // idle gaps longer than this do not count as active time

// Use-case "genres", scored from the first prompts of each session or chat.
export const CATEGORIES = [
  ['Building apps & sites', /\b(build|app|website|site|landing page|component|frontend|front-end|react|next\.?js|ui|page|feature|implement|dashboard|game|prototype|mvp|extension)\b/g],
  ['Fixing bugs', /\b(bug|bugs|error|errors|fix|fixing|broken|crash|crashing|failing|fails|doesn'?t work|not working|issue|traceback|exception|stack trace|debug)\b/g],
  ['Automation & agents', /\b(automate|automation|workflow|n8n|zapier|make\.com|agent|agents|cron|schedule|scheduled|webhook|integration|mcp|pipeline|bot|scrape|scraper)\b/g],
  ['Writing & content', /\b(write|writing|rewrite|script|post|linkedin|email|copy|blog|article|caption|newsletter|youtube|outline|tweet|thread|hook|title|description|proposal)\b/g],
  ['Data & analysis', /\b(data|analy[sz]e|analysis|csv|spreadsheet|sheet|excel|chart|report|metrics|sql|database|numbers|stats|dashboard|forecast)\b/g],
  ['Research & learning', /\b(research|explain|what is|how does|how do|learn|compare|summari[sz]e|understand|teach|why does|find out)\b/g],
  ['Design & media', /\b(design|logo|thumbnail|image|images|video|animation|animate|color|font|style|brand|branding|figma|render|edit|photo|music)\b/g],
  ['DevOps & setup', /\b(deploy|deployment|install|setup|set up|config|configure|server|docker|git|github|vercel|netlify|env|ssh|vps|aws|domain|dns|ci)\b/g],
  ['Refactoring & cleanup', /\b(refactor|clean ?up|organi[sz]e|rename|simplify|restructure|reorgani[sz]e|migrate|migration|tidy)\b/g],
  ['Testing & review', /\b(test|tests|testing|review|audit|verify|check|qa|lint|coverage)\b/g],
];

// Vietnamese keywords for the same genres (prompts are often written in Vietnamese).
const VI = w => new RegExp(`(?<![\\p{L}])(${w})(?![\\p{L}])`, 'gu');
const CATEGORIES_VI = {
  'Building apps & sites': VI('tạo|xây dựng|làm trang|làm app|tính năng|màn hình|trang web'),
  'Fixing bugs': VI('sửa|lỗi|bị lỗi|không chạy|ko chạy|hỏng|fix lỗi'),
  'Automation & agents': VI('tự động|tự động hóa|quy trình|lịch chạy'),
  'Writing & content': VI('viết|bài viết|nội dung|soạn|dịch'),
  'Data & analysis': VI('dữ liệu|báo cáo|thống kê|phân tích'),
  'Research & learning': VI('giải thích|tìm hiểu|so sánh|là gì|tại sao|hướng dẫn'),
  'Design & media': VI('thiết kế|giao diện|màu|hình ảnh'),
  'DevOps & setup': VI('cài|cài đặt|cấu hình|triển khai|máy chủ'),
  'Refactoring & cleanup': VI('dọn|tách|sắp xếp lại|tái cấu trúc'),
  'Testing & review': VI('kiểm tra|kiểm thử|rà soát|đánh giá'),
};

export function categorize(text) {
  if (!text) return 'Everything else';
  const t = text.toLowerCase();
  let cat = null, best = 0;
  for (const [name, re] of CATEGORIES) {
    const n = (t.match(re) || []).length + (t.match(CATEGORIES_VI[name]) || []).length;
    if (n > best) { best = n; cat = name; }
  }
  return cat || 'Everything else';
}

export const pad = n => (n < 10 ? '0' + n : '' + n);
export const dayKey = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const inc = (o, k, n = 1) => { o[k] = (o[k] || 0) + n; };

export function wordCount(s) {
  let n = 0, inWord = false;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    const ws = c === 32 || c === 10 || c === 9 || c === 13;
    if (!ws && !inWord) { n++; inWord = true; } else if (ws) inWord = false;
  }
  return n;
}

export function newAgg() {
  return {
    files: 0, bytes: 0, subagentFiles: 0,
    models: {},               // model -> { msgs, input, output, cacheRead, cacheWrite }
    tools: {}, skills: {}, slash: {}, mcp: {}, agentTypes: {}, langs: {},
    hours: new Array(24).fill(0), weekdays: new Array(7).fill(0),
    days: {},                 // YYYY-MM-DD -> { prompts, msgs, minutes, tokens, sessions }
    sessions: [],
    prompts: 0, promptWords: 0, slashPrompts: 0,
    please: 0, thanks: 0, sorry: 0, swears: 0, pushback: 0, allCaps: 0, questions: 0, wow: 0,
    interrupts: 0, absolutelyRight: 0, greatQuestion: 0, claudeWords: 0, assistantTurns: 0,
    gitCommits: 0, gitPushes: 0, webSearches: 0, webFetches: 0, subagentsSpawned: 0, todoUpdates: 0,
    linesWritten: 0, filesTouched: 0,
    entrypoints: {}, versions: {},
    firstPrompt: null, longestPrompt: null,
  };
}

// Counts one human prompt into the aggregate: words, the receipts, questions, and ALL CAPS.
// Returns the prompt's word count.
export function scorePrompt(A, prompt) {
  const words = wordCount(prompt);
  A.promptWords += words;
  const low = prompt.toLowerCase();
  if (/\b(please|pls|plz)\b|làm ơn|vui lòng/.test(low)) A.please++;
  if (/\b(thank you|thanks|thx|ty|tks|appreciate it)\b|cảm ơn|cám ơn/.test(low)) A.thanks++;
  if (/\b(sorry|my bad|apologies)\b|xin lỗi/.test(low)) A.sorry++;
  if (/\b(wtf|wth|ffs|fuck\w*|shit\w*|damn\w*|goddamn|ugh+|bruh|vcl|vl|đm|dm|clgt)\b|đéo|vãi/.test(low)) A.swears++;
  if (/\b(that'?s wrong|still (not|broken|doesn'?t|isn'?t)|not what i (asked|wanted)|doesn'?t work|try again|you broke|nope)\b|sai rồi|vẫn lỗi|vẫn chưa|không đúng|ko đúng|chưa đúng/.test(low)) A.pushback++;
  if (/\b(wow|amazing|incredible|perfect|beautiful|love it|nailed it|awesome|insane)\b|tuyệt|quá đỉnh|ngon lành|đẹp quá/.test(low)) A.wow++;
  if (prompt.includes('?')) A.questions++;
  const letters = prompt.replace(/[^A-Za-z]/g, '');
  if (letters.length >= 12 && letters.replace(/[^A-Z]/g, '').length / letters.length > 0.75) A.allCaps++;
  return words;
}

// Counts one Claude reply's text: words and the catchphrases.
export function scoreReply(A, text) {
  A.claudeWords += wordCount(text);
  if (/absolutely right/i.test(text)) A.absolutelyRight++;
  if (/great question/i.test(text)) A.greatQuestion++;
}

// ---------- shared scanner for the non-Claude readers ----------
// Tool names are mapped onto Claude Code's names so every tool gets the same stats and personality.
const LANGS = {
  ts: 'TypeScript', tsx: 'TypeScript', js: 'JavaScript', jsx: 'JavaScript', mjs: 'JavaScript', cjs: 'JavaScript',
  py: 'Python', ipynb: 'Python', rb: 'Ruby', go: 'Go', rs: 'Rust', java: 'Java', kt: 'Kotlin', swift: 'Swift',
  c: 'C', h: 'C', cpp: 'C++', cc: 'C++', hpp: 'C++', cs: 'C#', php: 'PHP', scala: 'Scala', dart: 'Dart',
  lua: 'Lua', r: 'R', vue: 'Vue', svelte: 'Svelte', html: 'HTML', htm: 'HTML', css: 'CSS', scss: 'CSS', less: 'CSS',
  md: 'Markdown', mdx: 'Markdown', json: 'JSON', yaml: 'YAML', yml: 'YAML', toml: 'TOML', xml: 'XML', csv: 'CSV',
  sql: 'SQL', sh: 'Shell', bash: 'Shell', zsh: 'Shell', svg: 'SVG', tf: 'Terraform', prisma: 'Prisma', graphql: 'GraphQL',
};
export const langOf = fp => { const base = String(fp).split(/[\\/]/).pop().toLowerCase(); return LANGS[base.includes('.') ? base.split('.').pop() : ''] || null; };

export function projectOf(cwd) {
  if (!cwd) return null;
  const root = String(cwd).split(/[\\/]\.claude[\\/]worktrees[\\/]/)[0].replace(/[\\/]+$/, '');
  return root.split(/[\\/]/).pop() || null;
}

export function makeScanner(year) {
  const A = newAgg();
  const Y0 = new Date(year, 0, 1).getTime();
  const minuteMap = new Uint8Array(367 * 1440);
  const fileSet = new Set();
  const day = k => (A.days[k] ||= { prompts: 0, msgs: 0, minutes: 0, tokens: 0, sessions: 0 });
  const inYear = ts => !!ts && new Date(ts).getFullYear() === year;
  const mark = (from, to) => { const a = Math.max(0, Math.floor((from - Y0) / 60000)), b = Math.min(minuteMap.length - 1, Math.floor((to - Y0) / 60000)); for (let i = a; i <= b; i++) minuteMap[i] = 1; };

  function session({ cwd = null, isSub = false } = {}) {
    const S = { cwd, start: 0, end: 0, last: 0, activeMs: 0, prompts: 0, msgs: 0, tokens: 0, text: '', textPrompts: 0, days: new Set() };
    const skillsSeen = new Set();
    const touch = (ts, active) => {
      if (!inYear(ts)) return false;
      if (!S.start || ts < S.start) S.start = ts;
      if (ts > S.end) S.end = ts;
      if (S.last && ts > S.last) {
        const add = Math.min(ts - S.last, GAP_CAP_MS);
        S.activeMs += add;
        if (!isSub) { day(dayKey(new Date(ts))).minutes += add / 60000; mark(ts - add, ts); }
      }
      if (ts > S.last) S.last = ts;
      if (!isSub && active) S.days.add(dayKey(new Date(ts)));
      return true;
    };
    return {
      setCwd(c) { if (!S.cwd && c) S.cwd = c; },
      event(ts) { touch(ts, false); },
      interrupt(ts) { if (touch(ts, false)) A.interrupts++; },
      prompt(ts, text) {
        if (isSub) { touch(ts, false); return; }
        const t = String(text || '').trim();
        if (!t || !touch(ts, true)) return;
        const d = new Date(ts), dk = dayKey(d);
        A.prompts++; S.prompts++; day(dk).prompts++;
        A.hours[d.getHours()]++; A.weekdays[d.getDay()]++;
        const slash = t.match(/^\/([a-z][\w:.-]*)(?=\s|$)/i);
        if (slash) { A.slashPrompts++; inc(A.slash, slash[1]); }
        const words = scorePrompt(A, t);
        if (S.textPrompts < 3) { S.text += ' ' + t.slice(0, 1500); S.textPrompts++; }
        if (!A.firstPrompt || ts < A.firstPrompt.ts) A.firstPrompt = { ts, text: t.replace(/\s+/g, ' ').slice(0, 160), project: projectOf(S.cwd) };
        if (!A.longestPrompt || words > A.longestPrompt.words) A.longestPrompt = { ts, words };
      },
      // One model response. u = { input, output, cacheRead, cacheWrite } with input excluding cached tokens.
      reply(ts, model, u, text, usd) {
        if (!touch(ts, true)) return;
        const dk = dayKey(new Date(ts));
        if (model) {
          const mm = (A.models[model] ||= { msgs: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, usd: 0 });
          mm.msgs++;
          if (u) { mm.input += u.input || 0; mm.output += u.output || 0; mm.cacheRead += u.cacheRead || 0; mm.cacheWrite += u.cacheWrite || 0; }
          if (usd) mm.usd += usd;
        }
        const tok = u ? (u.input || 0) + (u.output || 0) + (u.cacheRead || 0) + (u.cacheWrite || 0) : 0;
        S.tokens += tok; day(dk).tokens += tok;
        if (!isSub) { A.assistantTurns++; S.msgs++; day(dk).msgs++; }
        if (text) scoreReply(A, text);
      },
      // Tokens reported separately from the reply (Codex): no extra message counted.
      usage(ts, model, u) {
        if (!touch(ts, false) || !model) return;
        const mm = (A.models[model] ||= { msgs: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, usd: 0 });
        mm.input += u.input || 0; mm.output += u.output || 0; mm.cacheRead += u.cacheRead || 0; mm.cacheWrite += u.cacheWrite || 0;
        const tok = (u.input || 0) + (u.output || 0) + (u.cacheRead || 0) + (u.cacheWrite || 0);
        S.tokens += tok; day(dayKey(new Date(ts))).tokens += tok;
      },
      // name: canonical tool name (Bash, Read, Edit, Write, Grep, Glob, WebSearch, WebFetch, Agent, TodoWrite, Skill, MCP, or the raw name).
      // x: { command, file, files, lines, mcp, agentType, skill }
      tool(ts, name, x = {}) {
        if (!touch(ts, false)) return;
        inc(A.tools, name);
        if (name === 'MCP' && x.mcp) inc(A.mcp, x.mcp);
        if (name === 'Agent') { A.subagentsSpawned++; inc(A.agentTypes, x.agentType || 'general'); }
        if (name === 'WebSearch') A.webSearches++;
        if (name === 'WebFetch') A.webFetches++;
        if (name === 'TodoWrite') A.todoUpdates++;
        if (name === 'Skill' && x.skill) inc(A.skills, x.skill);
        const cmd = typeof x.command === 'string' ? x.command : '';
        if (cmd) {
          if (/\bgit\b[^\n]*\bcommit\b/.test(cmd)) A.gitCommits++;
          if (/\bgit\b[^\n]*\bpush\b/.test(cmd)) A.gitPushes++;
          // Agents without a Skill tool read the skill file directly.
          for (const m of cmd.matchAll(/skills[\\/]([\w.-]+)[\\/]SKILL\.md/g)) if (!skillsSeen.has(m[1])) { skillsSeen.add(m[1]); inc(A.skills, m[1]); }
        }
        const files = x.files || (x.file ? [x.file] : []);
        for (const fp of files) {
          if (typeof fp !== 'string') continue;
          for (const m of fp.matchAll(/skills[\\/]([\w.-]+)[\\/]SKILL\.md/g)) if (!skillsSeen.has(m[1])) { skillsSeen.add(m[1]); inc(A.skills, m[1]); }
          const lang = langOf(fp);
          if (lang) inc(A.langs, lang, name === 'Read' ? 1 : 3);
          if (name !== 'Read' && fileSet.size < 200000) fileSet.add(fp);
        }
        if (x.lines) A.linesWritten += x.lines;
      },
      end() {
        if (isSub || !S.start) return;
        for (const k of S.days) day(k).sessions++;
        A.sessions.push({
          project: projectOf(S.cwd) || 'unknown', cwd: S.cwd, start: S.start, end: S.end,
          activeMin: Math.round(S.activeMs / 60000), prompts: S.prompts, msgs: S.msgs, tokens: S.tokens,
          entry: null, cat: categorize(S.text), weekday: new Date(S.start).getDay(),
        });
      },
    };
  }
  return { A, minuteMap, session, done() { A.filesTouched = fileSet.size; A.files = A.sessions.length; return { A, minuteMap }; } };
}

// node:sqlite (Node 22.5+) reads the SQLite histories of Antigravity and OpenCode. Returns null when unavailable.
let SQLITE;
export async function loadSqlite() {
  if (SQLITE !== undefined) return SQLITE;
  const warn = process.emitWarning; process.emitWarning = () => {}; // older Node prints an experimental warning
  try { SQLITE = (await import('node:sqlite')).DatabaseSync; } catch { SQLITE = null; } finally { process.emitWarning = warn; }
  return SQLITE;
}

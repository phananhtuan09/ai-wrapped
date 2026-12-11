// AI Wrapped: reads Google Antigravity conversations (~/.gemini/antigravity/conversations/*.db). Read-only.
// Each conversation is a SQLite file whose rows hold protobuf blobs. There is no published schema, so only
// the few fields below are read, by field number:
//   steps.step_type 14 = user input (payload 19.2 = text), 15 = model turn (payload 20.1 = reply text, 20.7 = tool calls
//   with .2 name and .3 JSON args), metadata 1 = timestamp, metadata 9 = usage (1 model enum, 2 input, 3 output, 5 cached).
//   gen_metadata 1.3 = model enum, 1.21 = model display name.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeScanner, loadSqlite } from './common.mjs';

export const antigravityDir = () => path.join(os.homedir(), '.gemini', 'antigravity', 'conversations');


// Minimal protobuf reader: returns { field: [values] }, varints as Number, length-delimited as Buffer.
function pb(buf) {
  const out = {};
  if (!buf) return out;
  let i = 0;
  const varint = () => { let r = 0, m = 1, b; do { b = buf[i++]; r += (b & 0x7f) * m; m *= 128; } while (b & 0x80 && i < buf.length); return r; };
  try {
    while (i < buf.length) {
      const key = varint(), f = Math.floor(key / 8), wt = key & 7;
      let v;
      if (wt === 0) v = varint();
      else if (wt === 2) { const len = varint(); v = buf.subarray(i, i + len); i += len; }
      else if (wt === 1) { i += 8; continue; } else if (wt === 5) { i += 4; continue; } else break;
      (out[f] ||= []).push(v);
    }
  } catch {}
  return out;
}
const msg = (buf, ...path) => { let cur = buf; for (const f of path) { const m = pb(cur)[f]; if (!m || !Buffer.isBuffer(m[0])) return null; cur = m[0]; } return cur; };
const str = b => (Buffer.isBuffer(b) ? b.toString('utf8') : '');
const tsOf = meta => { const t = pb(msg(meta, 1)); return t[1] ? t[1][0] * 1000 + Math.floor((t[2]?.[0] || 0) / 1e6) : 0; };

const modelName = d => String(d).replace(/\s*\((low|medium|high|minimal|thinking|fast)\)\s*$/i, '').replace(/\s*\(([^)]*)\)/g, ' $1').trim();

const TOOLS = {
  run_command: 'Bash', view_file: 'Read', read_file: 'Read', view_code_item: 'Read', grep_search: 'Grep', codebase_search: 'Grep',
  find_by_name: 'Glob', list_dir: 'Glob', edit_file: 'Edit', replace_file_content: 'Edit', multi_replace_file_content: 'Edit',
  write_to_file: 'Write', write_file: 'Write', search_web: 'WebSearch', read_url_content: 'WebFetch', invoke_subagent: 'Agent',
  call_mcp_tool: 'MCP', webview_browser: 'Browser',
};

export async function scanAntigravity(year) {
  const dir = antigravityDir();
  if (!fs.existsSync(dir)) return null;
  const DB = await loadSqlite();
  if (!DB) return { error: 'Node 22.5+ is needed to read Antigravity history (node:sqlite).' };
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.db')).map(f => path.join(dir, f))
    .filter(f => { try { return new Date(fs.statSync(f).mtimeMs).getFullYear() >= year; } catch { return false; } });
  if (!files.length) return null;
  const sc = makeScanner(year);
  const models = {};

  const open = f => { try { return new DB(f, { readOnly: true }); } catch { return null; } };
  for (const f of files) {
    const db = open(f); if (!db) continue;
    try {
      for (const r of db.prepare('select data from gen_metadata').all()) {
        const g = msg(Buffer.from(r.data), 1); const p = pb(g);
        if (p[3] && (p[21] || p[19])) models[p[3][0]] = p[21] ? modelName(str(p[21][0])) : str(p[19][0]).split('-').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
      }
    } catch {} finally { db.close(); }
  }

  for (const f of files) {
    const db = open(f); if (!db) continue;
    try {
      const rows = db.prepare('select step_type, metadata, step_payload from steps order by idx').all();
      const isSub = !rows.some(r => r.step_type === 14);
      const S = sc.session({ isSub });
      for (const r of rows) {
        const meta = r.metadata ? Buffer.from(r.metadata) : null;
        const ts = tsOf(meta);
        if (!ts) continue;
        const pay = r.step_payload ? Buffer.from(r.step_payload) : null;
        if (r.step_type === 14) { S.prompt(ts, str(msg(pay, 19, 2))); continue; }
        if (r.step_type !== 15) { S.event(ts); continue; }
        const turn = pb(msg(pay, 20));
        for (const call of turn[7] || []) {
          const c = pb(call), name = str(c[2]?.[0]);
          let a = {}; try { a = JSON.parse(str(c[3]?.[0]) || '{}'); } catch {}
          if (a.Cwd) S.setCwd(a.Cwd);
          const tool = TOOLS[name] || name || 'unknown';
          const file = a.AbsolutePath || a.TargetFile || a.Path || a.FilePath || null;
          const body = a.CodeContent || a.Content || a.Replacement || a.ReplacementContent || '';
          S.tool(ts, tool, {
            command: a.CommandLine, mcp: a.ServerName, file, agentType: a.SubagentType || 'subagent',
            lines: (tool === 'Edit' || tool === 'Write') && typeof body === 'string' && body ? body.split('\n').length : 0,
          });
        }
        const u = pb(msg(meta, 9));
        const model = u[1] ? models[u[1][0]] || `Model ${u[1][0]}` : null;
        const text = str(turn[1]?.[0]);
        S.reply(ts, model, u[1] ? { input: u[2]?.[0] || 0, output: u[3]?.[0] || 0, cacheRead: u[5]?.[0] || 0 } : null, text);
      }
      S.end();
    } catch {} finally { db.close(); }
  }
  return { ...sc.done(), files: files.length };
}

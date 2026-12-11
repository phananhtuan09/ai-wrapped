// AI Wrapped: reads OpenCode history (~/.local/share/opencode/opencode.db). Read-only.
// Uses the session_v2 / session_message / session_part tables; only conversation tables are queried.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeScanner, loadSqlite } from './common.mjs';

export const opencodeDb = () => path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'opencode', 'opencode.db');

const BUILTIN = {
  read: 'Read', bash: 'Bash', shell: 'Bash', edit: 'Edit', patch: 'Edit', apply_patch: 'Edit', multiedit: 'Edit', write: 'Write',
  glob: 'Glob', list: 'Glob', grep: 'Grep', todowrite: 'TodoWrite', todoread: 'TodoWrite', skill: 'Skill', task: 'Agent',
  subagent: 'Agent', webfetch: 'WebFetch', websearch: 'WebSearch', execute: 'execute', question: 'question', invalid: null,
  list_mcp_resources: null, list_mcp_resource_templates: null,
};
const patchFiles = s => [...String(s).matchAll(/^\*\*\* (?:Add|Update) File: (.+)$/gm)].map(m => m[1].trim());
const patchLines = s => (String(s).match(/^\+(?!\+\+)/gm) || []).length;

function toolCall(S, ts, name, inp = {}) {
  const canon = name in BUILTIN ? BUILTIN[name] : 'MCP';
  if (!canon) return S.event(ts);
  const file = inp.filePath || inp.path || inp.file_path || null;
  const body = inp.content || inp.newString || '';
  const patch = inp.patchText || '';
  S.tool(ts, canon, {
    command: inp.command, mcp: canon === 'MCP' ? name.split('_')[0] : null, skill: inp.name,
    agentType: inp.subagent_type || inp.agent, files: patch ? patchFiles(patch) : file ? [file] : [],
    lines: patch ? patchLines(patch) : typeof body === 'string' && body ? body.split('\n').length : 0,
  });
}

export async function scanOpencode(year) {
  const file = opencodeDb();
  if (!fs.existsSync(file)) return null;
  const DB = await loadSqlite();
  if (!DB) return { error: 'Node 22.5+ is needed to read OpenCode history (node:sqlite).' };
  let db; try { db = new DB(file, { readOnly: true }); } catch (e) { return { error: e.message }; }
  const sc = makeScanner(year);
  try {
    const has = n => !!db.prepare("select 1 from sqlite_master where type='table' and name=?").get(n);
    if (!has('session_v2') || !has('session_message')) return { error: 'this OpenCode version stores history in an unknown format' };
    const from = new Date(year, 0, 1).getTime(), to = new Date(year + 1, 0, 1).getTime();
    const sessions = db.prepare('select id, parent_id, directory from session_v2 where time_updated >= ?').all(from);
    const msgs = db.prepare('select id, type, time_created, data from session_message where session_id = ? and time_created >= ? and time_created < ? order by seq');
    const parts = has('session_part') ? db.prepare("select message_id, time_created, data from session_part where session_id = ? and type = 'tool'") : null;
    for (const s of sessions) {
      const S = sc.session({ cwd: s.directory, isSub: !!s.parent_id });
      const partsByMsg = {};
      for (const p of parts ? parts.all(s.id) : []) (partsByMsg[p.message_id] ||= []).push(p);
      for (const m of msgs.all(s.id, from, to)) {
        let d; try { d = JSON.parse(m.data); } catch { continue; }
        const ts = m.time_created;
        if (m.type === 'user') { S.prompt(ts, d.text); continue; }
        if (m.type !== 'assistant') { S.event(ts); continue; }
        const content = Array.isArray(d.content) ? d.content : [];
        const seen = new Set();
        for (const c of content) if (c.type === 'tool') { seen.add(c.id); toolCall(S, ts, c.name, c.state?.input); }
        for (const p of partsByMsg[m.id] || []) { let c; try { c = JSON.parse(p.data); } catch { continue; } if (!seen.has(c.id)) toolCall(S, p.time_created, c.name, c.state?.input); }
        const text = content.filter(c => c.type === 'text').map(c => c.text || '').join('\n');
        const t = d.tokens || {};
        const model = d.model?.id ? String(d.model.id) : null;
        S.reply(ts, model, { input: t.input || 0, output: (t.output || 0) + (t.reasoning || 0), cacheRead: t.cache?.read || 0, cacheWrite: t.cache?.write || 0 }, text, d.cost || 0);
        if (d.error && /abort/i.test(JSON.stringify(d.error))) S.interrupt(ts);
      }
      S.end();
    }
  } finally { db.close(); }
  return { ...sc.done(), files: 1 };
}

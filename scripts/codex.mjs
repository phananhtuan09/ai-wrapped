// AI Wrapped: reads Codex CLI / IDE sessions (~/.codex/sessions/**/rollout-*.jsonl). Read-only.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeScanner } from './common.mjs';

export const codexDir = () => process.env.CODEX_HOME || path.join(os.homedir(), '.codex');

function walk(dir, out, year) {
  let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out, year);
    else if (e.name.endsWith('.jsonl')) { try { if (new Date(fs.statSync(p).mtimeMs).getFullYear() >= year) out.push(p); } catch {} }
  }
  return out;
}

const textOf = content => (Array.isArray(content) ? content : []).map(c => (c && typeof c.text === 'string' ? c.text : '')).join('\n').trim();
// Codex injects AGENTS.md, environment and skill blocks as user messages; real prompts never start with a tag.
const isNoise = t => !t || /^(<|# AGENTS\.md|<environment_context|<user_instructions)/.test(t);
const patchFiles = s => [...String(s).matchAll(/^\*\*\* (?:Add|Update) File: (.+)$/gm)].map(m => m[1].trim());
const patchLines = s => (String(s).match(/^\+(?!\+\+)/gm) || []).length;
const cmdText = c => (Array.isArray(c) ? c.join(' ') : typeof c === 'string' ? c : '');

export function scanCodex(year) {
  const root = path.join(codexDir(), 'sessions');
  if (!fs.existsSync(root)) return null;
  const files = [...walk(root, [], year), ...walk(path.join(codexDir(), 'archived_sessions'), [], year)];
  if (!files.length) return null;
  const sc = makeScanner(year);
  const seenThreads = new Set();

  for (const file of files) {
    let raw; try { raw = fs.readFileSync(file, 'utf8'); } catch { continue; }
    const lines = raw.split('\n');
    // Newer Codex logs each real action as an item; the outer `exec` call only wraps them.
    const hasItems = /"type":"(CommandExecution|McpToolCall|FileChange)"/.test(raw);
    const hasEventPrompts = raw.includes('"type":"user_message"');
    const hasEventReplies = raw.includes('"type":"agent_message"');
    let S = null, model = null, threadId = null;

    for (const l of lines) {
      if (!l) continue;
      let o; try { o = JSON.parse(l); } catch { continue; }
      const p = o.payload || {};
      const ts = Date.parse(o.timestamp);
      if (o.type === 'session_meta') {
        threadId = p.id || p.session_id;
        if (seenThreads.has(threadId)) break; // archived copy of a session already read
        seenThreads.add(threadId);
        S = sc.session({ cwd: p.cwd, isSub: p.thread_source === 'subagent' || (p.source && typeof p.source === 'object') });
        continue;
      }
      if (!S) S = sc.session({});
      if (o.type === 'turn_context') { if (p.model) model = p.model; S.setCwd(p.cwd); continue; }
      if (o.type === 'event_msg') {
        if (p.type === 'thread_settings_applied' && p.thread_settings?.model) model = p.thread_settings.model;
        else if (p.type === 'user_message' && hasEventPrompts) { const t = String(p.message || '').trim(); if (!isNoise(t)) S.prompt(ts, t); }
        else if (p.type === 'agent_message' && hasEventReplies) S.reply(ts, model, null, p.message || '');
        else if (p.type === 'turn_aborted') S.interrupt(ts);
        else if (p.type === 'token_count' && p.info?.last_token_usage) {
          const u = p.info.last_token_usage, cached = u.cached_input_tokens || 0;
          S.usage(ts, model, { input: Math.max(0, (u.input_tokens || 0) - cached), output: u.output_tokens || 0, cacheRead: cached, cacheWrite: u.cache_write_input_tokens || 0 });
        } else if (p.type === 'item_completed' && p.item) {
          const it = p.item;
          if (it.type === 'UserMessage' && !hasEventPrompts) { const t = textOf(it.content); if (!isNoise(t)) S.prompt(ts, t); }
          else if (it.type === 'AgentMessage' && !hasEventReplies) S.reply(ts, model, null, textOf(it.content));
          else if (it.type === 'CommandExecution') S.tool(ts, 'Bash', { command: cmdText(it.command) });
          else if (it.type === 'McpToolCall') S.tool(ts, 'MCP', { mcp: it.server });
          else if (it.type === 'FileChange') { const f = Object.keys(it.changes || {}); S.tool(ts, 'Edit', { files: f, lines: Object.values(it.changes || {}).reduce((a, c) => a + patchLines(c.unified_diff || c.content || ''), 0) }); }
          else if (it.type === 'ImageView') S.tool(ts, 'Read', {});
          else if (it.type === 'Extension' && /search/.test(it.kind || '')) S.tool(ts, 'WebSearch', {});
          else S.event(ts);
        } else S.event(ts);
        continue;
      }
      if (o.type === 'response_item') {
        const name = p.name;
        if (p.type === 'function_call' || p.type === 'custom_tool_call') {
          let args = {}; try { args = typeof p.arguments === 'string' ? JSON.parse(p.arguments) : p.arguments || {}; } catch {}
          if (name === 'spawn_agent') S.tool(ts, 'Agent', { agentType: args.agent_type || args.task_name });
          else if (name === 'update_plan') S.tool(ts, 'TodoWrite', {});
          else if (hasItems && (name === 'exec' || name === 'exec_command' || name === 'apply_patch' || name === 'write_stdin')) S.event(ts);
          else if (name === 'exec_command' || name === 'shell' || name === 'write_stdin') S.tool(ts, 'Bash', { command: cmdText(args.cmd || args.command) });
          else if (name === 'exec') S.tool(ts, 'Bash', { command: String(p.input || '') });
          else if (name === 'apply_patch') { const s = p.input || args.input || ''; S.tool(ts, 'Edit', { files: patchFiles(s), lines: patchLines(s) }); }
          else if (name && name.startsWith('mcp__')) S.tool(ts, 'MCP', { mcp: name.split('__')[1] });
          else S.event(ts);
        } else if (p.type === 'web_search_call') S.tool(ts, 'WebSearch', {});
        else S.event(ts);
      }
    }
    if (S) S.end();
  }
  return { ...sc.done(), files: files.length };
}

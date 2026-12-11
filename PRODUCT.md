# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Developers who use AI coding agents day to day and want a Spotify Wrapped style look back at their year.
Each person clones the repo and runs it on their own machine, so it must work with any combination of the supported tools, including only one of them.
They open the page once or twice, tap through the story, and may save the share card to post.

## Product Purpose

AI Wrapped turns the agent history already on a developer's computer into a tap-through story: hours, prompts, top models, skills, tools, projects, busiest day, value at API prices, and a personality.
The page opens on a tool picker; the person chooses one detected tool, or all of them combined, and then plays that story.
Success is a page that feels personal and fun, with numbers the person recognizes as true.

## Positioning

Everything is read locally from each tool's own history files and nothing is uploaded.
It covers several agents side by side instead of a single vendor's tool.

## Operating Context

A Node script (`scripts/wrapped.mjs`, Node 18+, no dependencies) scans local history and writes one self-contained HTML file plus a JSON file.
Supported tools and their local data:
- Claude Code: `~/.claude/projects/**.jsonl`, `history.jsonl`, `stats-cache.json`, merged across `CLAUDE_CONFIG_DIR` and every `~/.claude*` folder.
- Codex: `~/.codex/sessions/**.jsonl`.
- Antigravity: `~/.gemini/antigravity/conversations/*.db` (SQLite).
- OpenCode: `~/.local/share/opencode/opencode.db` (SQLite).
Tools that are not installed are skipped and not shown in the picker.
The page is viewed in a desktop or phone browser, with generated music and tap/keyboard controls.

## Capabilities and Constraints

- UI copy is Vietnamese only.
- One story per detected tool, plus an "all tools" story that combines them.
- Value is estimated from each model's API list price; the top-percent slide exists only for Claude Code, because only Claude Code has a published usage benchmark.
- Slides without data for a tool are skipped.
- The share card never shows prompt text, project names, or chat titles.
- Output stays a single HTML file that works offline apart from web fonts.

## Brand Commitments

- Fork of nateherkai/claude-wrapped (MIT); credit the original repo in the footer as a small text line.
- The AIS logo is not used.
- It is an unofficial fan project, not affiliated with Anthropic, OpenAI, Google, OpenCode, or Spotify; vendor logos are not reproduced.

## Evidence on Hand

Real data comes only from the running person's local history; there are no testimonials, user counts, or benchmarks beyond Anthropic's published Claude Code figure.
`?demo=1` shows sample data.

## Product Principles

- Private by default: local only, and nothing on the share card identifies projects or prompts.
- True numbers first; estimates are labelled as estimates.
- Each tool's story should feel like that tool's own world, while the flow stays the same.
- Degrade quietly: missing tools or missing fields hide slides instead of showing zeros.

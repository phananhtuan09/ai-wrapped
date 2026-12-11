# AI Wrapped

Nhìn lại một năm làm việc với các AI coding agent, kể theo kiểu Spotify Wrapped.
Script đọc lịch sử đã có sẵn trên máy bạn và dựng thành một trang story: số giờ, số prompt, model dùng nhiều nhất, skill, công cụ, dự án, ngày bận nhất, giá trị theo giá API và tính cách của bạn, kèm nhạc và một thẻ chia sẻ ở cuối.

Hỗ trợ bốn công cụ, cái nào có trên máy thì hiện cái đó:

- **Claude Code**: `~/.claude/projects/**.jsonl`
- **Codex**: `~/.codex/sessions/**.jsonl`
- **Antigravity**: `~/.gemini/antigravity/conversations/*.db`
- **OpenCode**: `~/.local/share/opencode/opencode.db`

Trang mở ra ở màn chọn công cụ: mỗi công cụ là một câu chuyện riêng, cộng thêm một câu chuyện "Tất cả công cụ" gộp lại.
Mỗi công cụ có thế giới hình ảnh riêng: Claude Code giữ phong cách cắt giấy của bản gốc, Codex là phiếu ghi nước đi cờ vua, Antigravity là thư máy bay, OpenCode là thẻ mượn thư viện.

![Codex, Antigravity và OpenCode với dữ liệu mẫu](docs/worlds.jpg)

Giao diện bằng tiếng Việt.
Dự án fan không chính thức, không liên kết với Anthropic, OpenAI, Google, OpenCode hay Spotify.

## Ghi công

Dự án phát triển từ [nateherkai/claude-wrapped](https://github.com/nateherkai/claude-wrapped) của Nate Herk (giấy phép MIT).
Toàn bộ trình phát story, nhạc, thẻ chia sẻ và phần đọc lịch sử Claude Code là của bản gốc.
Bản này thêm phần đọc Codex, Antigravity, OpenCode, màn chọn công cụ, câu chuyện gộp, giao diện riêng cho từng công cụ và bản dịch tiếng Việt.

## Cài đặt

Cần Node 18 trở lên (`node --version`).

```bash
git clone https://github.com/phananhtuan09/ai-wrapped ~/.claude/skills/ai-wrapped
```

## Chạy

Trong Claude Code, gõ:

```
/ai-wrapped
```

Hoặc chạy trực tiếp:

```bash
node ~/.claude/skills/ai-wrapped/scripts/wrapped.mjs
```

Tuỳ chọn: `--year 2025`, `--name Alex`, `--chat <file export claude.ai>`, `--out <thư mục>`, `--no-open`.

Trang được lưu ở `~/ai-wrapped/ai-wrapped-<năm>.html`, là một file duy nhất nên mở lại lúc nào cũng được.
Thêm `?demo=1` vào URL để xem dữ liệu mẫu, `?mute=1` để tắt tiếng khi mở.

## Quyền riêng tư

Mọi thứ chạy trên máy bạn, không gửi gì đi.
Trang có hiện prompt đầu tiên của năm và tên thư mục dự án; thẻ chia sẻ thì không, nên đăng lên được.

## Muốn đủ cả năm cho lần sau?

Claude Code mặc định xoá phiên cũ hơn 30 ngày.
Thêm dòng này vào `~/.claude/settings.json` để giữ cả năm:

```json
{ "cleanupPeriodDays": 400 }
```

## Ước tính

- Giá trị theo giá API là số token nhân với giá niêm yết của từng model, không phải số tiền bạn đã trả nếu dùng gói thuê bao.
- Slide "top phần trăm" chỉ có ở Claude Code, vì chỉ Claude Code có số liệu sử dụng do Anthropic công bố.

## Giấy phép

MIT, giữ nguyên bản quyền của Nate Herk cho phần gốc.

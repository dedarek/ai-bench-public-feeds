# ai-bench-public-feeds

Automated 6-hourly mirror of **public official AI feeds** for environments that cannot directly reach `deepmind.google` or `datasets-server.huggingface.co`.

- **No secrets, no private data, no internal URLs.**
- Upstream sources:
  - Google DeepMind Blog RSS: `https://deepmind.google/blog/rss.xml` → `feeds/deepmind-rss.xml`
  - LMArena Official Leaderboard Dataset (`lmarena-ai/leaderboard-dataset` via HF `datasets-server`):
    - `feeds/lmarena-text-latest.json` (structured overall text Elo ratings)
    - `feeds/lmarena-radar.md` (compact Top 60 Markdown table)
    - `feeds/lmarena-subboards-summary.json` (vision / code / agent summary snapshots, best-effort)
  - Sync manifest: `feeds/manifest.json`

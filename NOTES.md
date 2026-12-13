# unminify — build notes

GOAL: working `unminify` v0.1 on the phone (Node ESM, acorn only) covering plan Phases 1–3
with interfaces for 4–6.

## Measured (this device: Galaxy A52Q/Termux, Node 24, 5.5 GB RAM)
- 9.2 MB minified JS, static mode, heap capped at 900 MB:
  **5.0 s, peak RSS 764 MB**, 136 701 units, output 11.7 MB, all 56 tests pass.
- Small project (2 files): 0.2 s, peak RSS 42 MB.
- Lexer: 9.2 MB / 2.73 M tokens in 1.5 s. Reindent: 2.2 s.

## Decisions
- Node 24 instead of Rust: no cargo on device; oxc/tree-sitter crates would need a full
  cross-build on a 6 GB phone. acorn is pure JS, parses large units fine, and the AST engine is
  isolated behind `src/js/*` so a Rust backend can replace it later.
- Own lexer (`src/js/lexer.js`): token-exact edits need positions, and statement splitting must
  work on fragments acorn rejects.
- Rename is binding-scoped, never textual: acorn AST -> scope tree -> edit spans. Shorthand
  properties expand to `key: newName`, import/export aliases keep the external name.
- Exported / `module.exports` / `window.*` bindings are API-locked by default.
- Validation = re-parse + binding-normalised AST fingerprint (identifier names replaced by
  binding identity). Any structural drift discards the rename. No input is executed.
- Formatting = structural reindent over the token stream (whitespace only, cannot change tokens).
- Large-file rule: whole-file AST only <= 1 MB; above that, units are parsed individually and
  only local bindings are renamed (cross-unit program-scope renames cannot be proven safe).
- Static mode on files > 1 MB skips AST work entirely (no rename map exists).
- Child process re-execs with `--max-old-space-size=900` unless `UNMINIFY_HEAP` is set.
- AI backend behind `src/ai/backend.js`; `mock` is deterministic for tests; `llamacpp` uses
  `/v1/chat/completions` and validates the JSON rename map.

## Unverified
- Real llama.cpp inference on this device: no `llama-server` binary installed, model not
  downloaded (upstream q4_k_m resolves, content-length 1 117 320 768 B).
- Lua/Python/TS/Java parsers (Phase 6): detect-only, files copied verbatim and flagged.
- Behaviour equivalence: deliberately not run (executing untrusted input is out of scope).

## Next
- Bundler-aware deobfuscation (Webpack module table extraction, string-array folding).
- Per-chunk analysis cache beyond file-hash resume.
- TS via a second parser backend; Lua/Python adapters behind the same symbol interface.

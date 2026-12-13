# unminify

Reconstructs minified / bundled / obfuscated source into a readable, validated, agent-ready
codebase. Static analysis runs first; a local GGUF model is optional and only proposes names,
which are then re-checked against the AST before anything is written.

> Names produced by a model are **inferred**, never presented as recovered originals. The
> metadata records evidence and confidence for every one of them.

## Status

| area | state |
| --- | --- |
| Phase 1 static pipeline (scan, detect, source maps, split, reindent, deps) | implemented |
| Phase 2 model backend (llama.cpp HTTP, aliases, download, GGUF inspect, benchmark) | implemented, **model run not verified on this device** |
| Phase 3 dependency permission policy + project symbol/dep graph | implemented (`ask`/`allow`/`deny`, enforced in the filesystem layer) |
| Phase 4 validation, confidence, resume, reports, crash-safe state | implemented |
| Phase 5 Android memory discipline (unit-split, 900 MB test, no whole-file AST > 1 MB) | implemented, measured below |
| Phase 6 Lua/Python/TS/Java parsers | not implemented: those files are copied verbatim and flagged |

## Usage

```bash
unminify app.min.js                     # static: format + dependency report
unminify ./project -o ./restored        # whole tree
unminify app.min.js --model qwenx       # + local model name proposals
unminify ./project --dependency-policy ask
unminify ./project --resume --report
unminify ./project --dry-run
unminify models list
unminify models download qwenx
unminify models inspect qwenx
unminify models benchmark qwenx
```

Run it without installing: `node bin/unminify.js …` (Node ≥ 20, no native deps).

Exit codes: `0` ok, `1` failure/blocked, `2` usage.

## How it works

```
scan → source-map recovery → token split → AST (whole file ≤1 MB, else per unit)
     → static symbol/dep index → [model: rename proposals] → binding-exact rename
     → reindent (whitespace only) → validate → write + metadata
```

- **Never trust model text.** The model returns `{"renames":{"a":"alpha"}}`. Names are applied
  only to bindings found by static analysis, only if they parse, are not reserved words, do not
  collide, and pass a binding-normalised AST fingerprint comparison against the original.
- **Exports are API-locked** (`export`, `module.exports`, `window.x`) so public names survive.
  `--rename-exports` opts out.
- **No execution.** Input is never run, never `eval`'d, and prompts are not derived from file
  names or comments. Source is fenced as untrusted data.
- **Filesystem permission layer.** Dependencies outside the project root are resolved through
  `realpath` + containment checks; `deny` refuses, `allow` permits listed `--allow-dir`s, `ask`
  prompts on a TTY (non-TTY defaults to deny).
- **Reindent cannot change tokens**: it adds whitespace to the existing token stream. Formatting
  is therefore always behaviour-preserving, even on unparsable fragments.

## Output

```
restored/
├── app.min.js                  # restored (same relative path as input)
├── shared/utils.js
├── UNMINIFY.md                 # agent briefing: verified vs inferred
└── .unminify/
    ├── manifest.json           # hashes, transforms, validation, provenance
    ├── symbols.json            # bindings + inferred renames + imports/exports
    ├── dependencies.json       # resolved / unresolved / denied / external
    ├── confidence.json         # per-rename score + evidence
    ├── restoration-report.md   # measured run results
    ├── state.json              # resume state (crash-safe)
    └── audit.log               # every read/write/model call
```

Confidence is computed from evidence (kind, reference count, literal hints, validator pass),
not from model self-report: `≥0.75` high, `≥0.5` medium, else low.

## Model configuration

`~/.config/unminify/config.toml` (or `./unminify.toml`):

```toml
[models.qwenx]
repo = "Qwen/Qwen2.5-Coder-1.5B-Instruct-GGUF"
file = "qwen2.5-coder-1.5b-instruct-q4_k_m.gguf"
context = 4096
temperature = 0.1
# host = "http://127.0.0.1:8080"
```

Inference expects a running `llama-server` (OpenAI-compatible `/v1/chat/completions`).
The model is a backend detail: `--model mock` runs a deterministic placeholder backend used by
the test suite, `--model none` is pure static mode.

## Tests

```bash
npm test                 # all suites, including the 9 MB / 900 MB-heap case
```

Benchmarks measured on the target device are printed by `test/big.test.js`.

## Limits (honest)

- No behaviour equivalence testing: running untrusted input is out of scope, so validation is
  syntactic + structural (AST fingerprint) only.
- Reindent is not a full pretty-printer (no line wrapping of long expressions).
- Minified files under 1 MB get whole-file scope analysis; larger files only get locals renamed,
  because cross-unit program-scope renames cannot be proven safe without a whole-file AST.
- Bundler-specific deobfuscation (Webpack module extraction, string-array folding) is not
  implemented yet; bundles are formatted and mapped, not un-bundled.

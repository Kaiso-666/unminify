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
| Phase 2 model backend (llama.cpp HTTP, auto-download, auto-serve, GGUF inspect, benchmark) | implemented and measured on-device |
| Phase 2b semantic renaming (offline, no model) | implemented — see below |
| Phase 3 dependency permission policy + project symbol/dep graph | implemented (`ask`/`allow`/`deny`, enforced in the filesystem layer) |
| Phase 4 validation, confidence, resume, reports, crash-safe state | implemented |
| Phase 5 Android memory discipline (unit-split, 900 MB test, no whole-file AST > 1 MB) | implemented, measured below |
| Phase 6 Lua/Python/TS/Java parsers | not implemented: those files are copied verbatim and flagged |

## Install

Termux / Android:

```bash
pkg install nodejs llama-cpp
git clone https://github.com/Kaiso-666/unminify.git && cd unminify
npm install
npm install -g .          # -> /data/data/com.termux/files/usr/bin/unminify
```

Any Linux with Node ≥ 20 works the same (`llama-server` optional; without it the offline
semantic engine still runs).

## Usage

```bash
unminify rename                 # name the current directory -> ./renamed; zero setup
unminify rename ./project -o ./named
unminify app.min.js             # static format + semantic names + dependency report
unminify ./project -o ./restored
unminify ./project --dependency-policy ask
unminify ./project --resume --report
unminify ./project --dry-run
unminify models list
unminify models download qwenx
unminify models inspect qwenx
unminify models benchmark qwenx
```

`unminify rename` needs no arguments and no running server:

1. resolves the default model (`qwenx`, overridable with `-m` or `default_model` in config);
2. downloads it from Hugging Face once if missing (~1.1 GB, resumable, SHA-256 checked
   against the upstream LFS digest; a CDN below 600 KB/s for 15 s is abandoned and retried
   through hf-mirror.com, and `--mirror` sets any other host);
3. starts `llama-server` on the first free port near 8099 with device-tuned threads;
4. names with the offline semantic engine first, asking the model only about bindings the
   engine left unnamed;
5. stops the server it started when the job ends (`--keep-server` keeps it).

If the runtime is missing, the download fails, or you pass `--no-download`, the run degrades to
offline semantic naming with a warning instead of failing.

Run it without installing: `node bin/unminify.js …` (Node ≥ 20, no native deps).

Exit codes: `0` ok, `1` failure/blocked, `2` usage.

## Semantic renaming

Functionality name: **`rename`**. It renames variables, parameters, functions and classes from
what the code does — offline, with no model required:

```bash
unminify rename                               # cwd, default model, auto-download/server
unminify rename app.min.js -o named/          # explicit target
unminify app.min.js --rename semantic         # offline engine only, no model
unminify app.min.js --explain                 # print every decision + evidence
unminify app.min.js --rename llm --model qwenx --llm-override   # model overrides semantics
unminify app.min.js --rename off              # disable
unminify rename --no-download                 # never fetch weights
```

Evidence used (all syntactic; no execution):

| evidence | example | inferred name |
| --- | --- | --- |
| imported symbol | `import {calculate as _0xc}` | `calculate` |
| URL literal | `"https://api.example.com/users"`, `fetch(url + "/" + id)` | `API_URL`, `userId`, `fetchUsers` |
| API chain | `fetch`, `response.json()`, `localStorage.getItem("auth-token")` | `response`, `payload`, `authToken` |
| DOM call | `document.querySelector("#app")` | `appElement` |
| event role | 2nd arg of `addEventListener("click", …)` | handler `handleClick`, param `event` |
| boolean return | `return items.length > 0` | `hasItems` |
| callback role | `.map(fn)` | `item`, `index`, `array` |
| operator role | `total += i`, `i++`, `a*b` | `total`, `index`, `multiply`, `factor` |
| property usage | `x.userId`, `this._x[key]` | `userId`, `key` |
| class shape | methods `get`/`set`, `render`, `fetch` | `Store`, `View`, `ApiClient` |

Rules: exports stay API-locked (`--rename-exports` opts out); member/method names are never
touched; a name must be collision-free and shadow-free; every applied rename is re-parsed and
checked with a binding-normalised AST fingerprint, otherwise it is rolled back per unit.
Confidence and alternatives per binding go to `.unminify/names.json`.

`--rename auto` (default) uses the model when one is reachable, otherwise the offline engine;
the offline proposals are also passed to the model as hints so both agree on vocabulary.

Semantic renaming runs on files up to 1.5 MB. The 9 MB case keeps the fast formatting path and
reports `semantic-skipped:size` rather than silently doing nothing.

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
    ├── names.json              # applied + skipped names, alternatives, reasons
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
# host = "http://127.0.0.1:8099"
```

### Chosen model for this device

`qwenx` = **Qwen2.5-Coder-1.5B-Instruct Q4_K_M** (1.12 GB). Q4_K is
KleidiAI-accelerated on this SoC while Q5_K is not, so Q4_K_M is both smaller and faster at
equal-or-better speed than larger quants; 3B needs ~2.1 GB of weights and swaps on a 720G.

```bash
pkg install llama-cpp
unminify models download qwenx        # resumable, GGUF magic + size verified
# optional: aria2c -c -x 8 -s 8 -k 1M -o <file>.gguf.part <hf-url>   (parallel resume)
./scripts/serve.sh                    # llama-server on 127.0.0.1:8099, 4 threads, 4k ctx
unminify models benchmark qwenx
unminify rename ./project --model qwenx --rename llm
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
- Class **fields** (`this._0x14`) and method names are not renamed: they are part of the object's
  public shape and the structural validator intentionally treats property names as identity.
- Semantic names are inferences with evidence, not recovered identifiers; `names.json` records
  the reasoning and confidence for each one.
- Bundler-specific deobfuscation (Webpack module extraction, string-array folding) is not
  implemented yet; bundles are formatted and mapped, not un-bundled.

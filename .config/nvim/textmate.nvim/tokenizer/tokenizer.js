#!/usr/bin/env node
// Long-lived tokenizer process driven by Neovim over stdin/stdout.
//
// A VSCode color theme is loaded into the registry so token colors are resolved
// exactly as VSCode resolves them (scope-selector matching, specificity, parent
// scopes). tokenizeLine2 yields binary metadata encoding a color-map index and
// a font style; both are forwarded to Neovim, which builds highlight groups
// from the color map.
//
// Tokenization is incremental: per-buffer rule-stack state is cached so an edit
// only re-tokenizes from the first changed line until the grammar state
// re-converges with the previous pass. The response therefore reports a single
// contiguous changed line range rather than the whole buffer.
//
// Protocol: newline-delimited JSON, one message per line.
//   Request:  { "id": <n>, "type": "tokenize", "bufId": <n>, "scopeName": "source.ts", "lines": ["..."] }
//   Response: { "id": <n>, "type": "ok", "start": <n>, "stop": <n>, "lineCount": <n>,
//               "tokens": [ [ s, e, c, y, s, e, c, y, ... ], ... ] }
//             tokens cover the changed line range [start, stop); lines outside it
//             are unchanged and reuse the client's existing highlights. Each line
//             is a flat array of 4-tuples (one JSON object per token costs a
//             table per token to decode on the Lua side).
//             s/e = byte offsets, c = color-map index, y = font-style bits
//             (1=italic, 2=bold, 4=underline, 8=strikethrough)
//   RangeReq: { "id": <n>, "type": "tokenizeRange", "bufId": <n>, "scopeName": "source.ts",
//               "startRow": <n>, "endRow": <n>, "newEndRow": <n>, "lines": ["..."] }
//             lines are the NEW buffer rows for [startRow, newEndRow); startRow/endRow
//             are the replaced range in the OLD buffer. Reuses the cached prefix and
//             suffix. Errors when no cached state exists; caller retries with `tokenize`.
//   Drop:     { "type": "drop", "bufId": <n> }  (frees cached buffer state; no reply)
//   Ready:    { "type": "ready", "colorMap": ["#......", ...] }
//
// argv[2] must be a path to a VSCode theme JSON file (with a `tokenColors` array).

// Cache compiled JS across launches so the first mapped buffer opens sooner.
// Optional chaining keeps this a no-op on Node versions without the API.
require("module").enableCompileCache?.();

const fs = require("fs");
const path = require("path");
const vsctm = require("vscode-textmate");
const oniguruma = require("vscode-oniguruma");

const ROOT = __dirname;
const GRAMMAR_DIR = path.join(ROOT, "grammars");
const manifest = JSON.parse(
  fs.readFileSync(path.join(ROOT, "grammars.json"), "utf8"),
);

// vscode-textmate token metadata bit layout (stable in v9):
//   font style occupies bits 11-14, foreground index bits 15-23.
const FOREGROUND_MASK = 0x00ff8000;
const FOREGROUND_OFFSET = 15;
const FONT_STYLE_OFFSET = 11;
const FONT_STYLE_MASK = 0xf; // italic|bold|underline|strikethrough after shift

const INITIAL = vsctm.INITIAL;

// Same guards VS Code applies (editor.maxTokenizationLineLength, and the
// per-line time budget in its TextMate support). Minified files otherwise
// stall the process for seconds on a single line.
const MAX_LINE_LENGTH = 20000;
const LINE_TIME_LIMIT_MS = 500;

// Grammar state (ruleStack) in effect *before* line `idx`, given an array of the
// end states produced *after* each line. Line 0 always begins from INITIAL.
function beginStateAt(endStates, idx) {
  return idx <= 0 ? INITIAL : endStates[idx - 1] || INITIAL;
}

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + "\n");
}

function loadRawGrammar(scopeName) {
  const entry = manifest[scopeName];
  if (!entry) {
    return null;
  }
  const filePath = path.join(GRAMMAR_DIR, entry.file);
  if (!fs.existsSync(filePath)) {
    return null;
  }
  const content = fs.readFileSync(filePath, "utf8");
  // parseRawGrammar uses the extension to pick the plist vs JSON parser.
  return vsctm.parseRawGrammar(content, filePath);
}

function loadTheme(themePath) {
  if (!themePath || !fs.existsSync(themePath)) {
    throw new Error(`theme file not found: ${themePath}`);
  }
  const raw = JSON.parse(fs.readFileSync(themePath, "utf8"));
  // VSCode themes name the rule array `tokenColors`; vscode-textmate wants `settings`.
  const settings = [...(raw.tokenColors || raw.settings || [])];
  return { name: raw.name, settings: settings.concat(aliasRules(settings)) };
}

// Grammar scopes the theme has no rule for, each mapped to the scope whose
// color it should borrow. The Lua grammar tags calls `support.function.*` and
// `a.b` fields `entity.other.attribute`; gruvbox styles neither, so calls and
// fields rendered in the default foreground. (VSCode hides this gap behind the
// Lua extension's semantic tokens, which are disabled here.) Borrowing keeps
// every theme variant (dark/light) consistent with itself.
const SCOPE_ALIASES = {
  "source.lua support.function.any-method": "entity.name.function",
  "source.lua support.function": "support.function.builtin",
  "source.lua entity.other.attribute": "variable.other",
};

function aliasRules(settings) {
  const lookup = (scope) => {
    for (const rule of settings) {
      const scopes = [].concat(rule.scope || []).flatMap((s) => s.split(","));
      if (rule.settings && scopes.some((s) => s.trim() === scope)) {
        return rule.settings;
      }
    }
    return null;
  };
  const rules = [];
  for (const [scope, source] of Object.entries(SCOPE_ALIASES)) {
    const found = lookup(source);
    if (found) {
      rules.push({ scope, settings: { ...found } });
    }
  }
  return rules;
}

async function createRegistry(theme) {
  const wasmPath = require.resolve("vscode-oniguruma/release/onig.wasm");
  const wasmBin = fs.readFileSync(wasmPath).buffer;
  await oniguruma.loadWASM(wasmBin);

  const onigLib = Promise.resolve({
    createOnigScanner: (patterns) => new oniguruma.OnigScanner(patterns),
    createOnigString: (s) => new oniguruma.OnigString(s),
  });

  return new vsctm.Registry({
    onigLib,
    theme,
    loadGrammar: async (scopeName) => loadRawGrammar(scopeName),
  });
}

// Converts vscode-textmate UTF-16 token offsets to byte offsets for one line,
// emitting a flat [s, e, c, y, ...] array.
// tokenizeLine2 returns a flat Uint32Array: [startIndex, metadata, ...].
function toByteTokens(line, binTokens) {
  const count = binTokens.length / 2;
  const out = [];
  // Pure-ASCII lines (the common case) have identical UTF-16 and byte offsets,
  // so skip the per-token substring + byteLength conversion.
  const ascii = Buffer.byteLength(line, "utf8") === line.length;
  let lastUtf16 = 0;
  let lastByte = 0;
  for (let i = 0; i < count; i++) {
    const startIndex = binTokens[2 * i];
    const metadata = binTokens[2 * i + 1];
    const endIndex = i + 1 < count ? binTokens[2 * (i + 1)] : line.length;

    let s;
    let e;
    if (ascii) {
      s = startIndex;
      e = endIndex;
    } else {
      lastByte += Buffer.byteLength(line.slice(lastUtf16, startIndex), "utf8");
      s = lastByte;
      lastByte += Buffer.byteLength(line.slice(startIndex, endIndex), "utf8");
      e = lastByte;
      lastUtf16 = endIndex;
    }

    const color = (metadata & FOREGROUND_MASK) >>> FOREGROUND_OFFSET;
    const style = (metadata >>> FONT_STYLE_OFFSET) & FONT_STYLE_MASK;
    if (e > s && (color !== 0 || style !== 0)) {
      out.push(s, e, color, style);
    }
  }
  return out;
}

// Tokenizes one line from `stack`. Over-long lines are left unhighlighted and
// a line that hits the time budget keeps its partial tokens; both carry the
// begin state through unchanged, as VS Code does, so later lines still
// tokenize from a sane state.
function tokenizeLine(grammar, line, stack) {
  if (line.length > MAX_LINE_LENGTH) {
    return { tokens: [], ruleStack: stack };
  }
  const result = grammar.tokenizeLine2(line, stack, LINE_TIME_LIMIT_MS);
  return {
    tokens: toByteTokens(line, result.tokens),
    ruleStack: result.stoppedEarly ? stack : result.ruleStack,
  };
}

// Replaces arr[start, start + deleteCount) with `items`. Splices in place,
// which is a memmove at worst; very large inserts rebuild the array instead
// because spreading them into splice() can exceed the argument limit.
function spliceArray(arr, start, deleteCount, items) {
  if (items.length > 10000) {
    return arr.slice(0, start).concat(items, arr.slice(start + deleteCount));
  }
  arr.splice(start, deleteCount, ...items);
  return arr;
}

async function main() {
  const theme = loadTheme(process.argv[2]);
  const registry = await createRegistry(theme);
  const colorMap = registry.getColorMap();
  const grammarCache = new Map();
  // bufId -> { scopeName, lines: string[], endState: StateStack[] }
  // endState[i] is the grammar rule stack after tokenizing line i.
  const bufferState = new Map();

  async function getGrammar(scopeName) {
    if (grammarCache.has(scopeName)) {
      return grammarCache.get(scopeName);
    }
    const grammar = await registry.loadGrammar(scopeName);
    grammarCache.set(scopeName, grammar);
    return grammar;
  }

  // Re-tokenize only what an edit could have changed. Lines shared as a textual
  // prefix keep their cached tokens; from the first differing line we tokenize
  // forward, stopping as soon as we re-enter the unchanged textual suffix with a
  // rule stack matching the previous pass (state convergence). The returned
  // range [start, stop) is the only region whose tokens may have changed.
  function tokenizeIncremental(grammar, bufId, scopeName, newLines) {
    let prev = bufferState.get(bufId);
    if (!prev || prev.scopeName !== scopeName) {
      prev = { scopeName, lines: [], endState: [] };
    }
    const oldLines = prev.lines;
    const oldEnd = prev.endState;
    const oldLen = oldLines.length;
    const newLen = newLines.length;

    let prefix = 0;
    while (
      prefix < oldLen &&
      prefix < newLen &&
      oldLines[prefix] === newLines[prefix]
    ) {
      prefix++;
    }

    let suffix = 0;
    while (
      suffix < oldLen - prefix &&
      suffix < newLen - prefix &&
      oldLines[oldLen - 1 - suffix] === newLines[newLen - 1 - suffix]
    ) {
      suffix++;
    }

    const delta = newLen - oldLen;
    const suffixStart = newLen - suffix;
    const newEnd = oldEnd.slice(0, prefix);
    const changed = [];
    let stack = beginStateAt(oldEnd, prefix);
    let i = prefix;
    while (i < newLen) {
      // Inside the unchanged textual suffix, identical begin state guarantees
      // identical tokens for this and every following line, so stop early.
      if (i >= suffixStart && stack.equals(beginStateAt(oldEnd, i - delta))) {
        break;
      }
      const result = tokenizeLine(grammar, newLines[i], stack);
      changed.push(result.tokens);
      newEnd[i] = result.ruleStack;
      stack = result.ruleStack;
      i++;
    }
    for (let j = i; j < newLen; j++) {
      newEnd[j] = oldEnd[j - delta];
    }

    bufferState.set(bufId, { scopeName, lines: newLines, endState: newEnd });

    // Repaint one line of left context. An extmark ending at the last column of
    // the line above the changed range bleeds onto the changed range when a
    // newline is inserted at that column (the client paints with end-right
    // gravity so typed characters extend a token). The client clears the changed
    // range before repainting, which drops the bled mark, so re-emit that line's
    // tokens to restore it. Its begin state is unchanged, so this only adds a
    // single line of work.
    if (prefix > 0) {
      const ctx = tokenizeLine(
        grammar,
        newLines[prefix - 1],
        beginStateAt(newEnd, prefix - 1),
      );
      changed.unshift(ctx.tokens);
      return { start: prefix - 1, stop: i, tokens: changed, lineCount: newLen };
    }
    return { start: prefix, stop: i, tokens: changed, lineCount: newLen };
  }

  // Re-tokenize a single edited region whose bounds are already known (from
  // Neovim's on_lines change info), avoiding both the O(n) textual diff and the
  // O(n) wire cost of resending the whole buffer. `firstline`/`endRow` are the
  // replaced row range in the OLD buffer; `newEndRow` is the end row in the NEW
  // buffer; `lines` are the new buffer rows for [firstline, newEndRow). The
  // unchanged prefix [0, firstline) and suffix [endRow, oldLen) are reused from
  // cache. Requires cached state for `bufId`; the caller falls back to a full
  // tokenize otherwise.
  function tokenizeRange(grammar, bufId, scopeName, firstline, endRow, newEndRow, rangeLines) {
    const prev = bufferState.get(bufId);
    if (!prev || prev.scopeName !== scopeName) {
      return null;
    }
    // The cached arrays are spliced in place: copying them would make every
    // keystroke O(buffer length). Read the two states the splice overwrites
    // first: the begin state of the edit, and the old begin state of the first
    // suffix row (old row endRow), which the convergence check needs.
    let stack = beginStateAt(prev.endState, firstline);
    let oldBegin = beginStateAt(prev.endState, endRow);
    const removed = endRow - firstline;
    const newLines = spliceArray(prev.lines, firstline, removed, rangeLines);
    const newEnd = spliceArray(prev.endState, firstline, removed, new Array(rangeLines.length).fill(INITIAL));
    const newLen = newLines.length;

    const changed = [];
    let i = firstline;
    while (i < newLen) {
      // Inside the unchanged textual suffix, an identical begin state guarantees
      // identical tokens for this and every following line, so stop early.
      // `oldBegin` is the previous pass's begin state for new row i.
      if (i >= newEndRow && stack.equals(oldBegin)) {
        break;
      }
      const result = tokenizeLine(grammar, newLines[i], stack);
      changed.push(result.tokens);
      if (i >= newEndRow) {
        // Old end state of this suffix row is the old begin state of the next.
        oldBegin = newEnd[i] || INITIAL;
      }
      newEnd[i] = result.ruleStack;
      stack = result.ruleStack;
      i++;
    }
    // Rows from i on keep their spliced-in old end states.

    bufferState.set(bufId, { scopeName, lines: newLines, endState: newEnd });

    // Repaint one line of left context (see tokenizeIncremental for rationale).
    if (firstline > 0) {
      const ctx = tokenizeLine(grammar, newLines[firstline - 1], beginStateAt(newEnd, firstline - 1));
      changed.unshift(ctx.tokens);
      return { start: firstline - 1, stop: i, tokens: changed, lineCount: newLen };
    }
    return { start: firstline, stop: i, tokens: changed, lineCount: newLen };
  }

  async function handle(msg) {
    if (msg.type === "ping") {
      send({ id: msg.id, type: "ok", pong: true });
      return;
    }
    if (msg.type === "drop") {
      bufferState.delete(msg.bufId);
      return;
    }
    if (msg.type === "tokenize") {
      const grammar = await getGrammar(msg.scopeName);
      if (!grammar) {
        send({
          id: msg.id,
          type: "error",
          message: `no grammar for scope ${msg.scopeName}`,
        });
        return;
      }
      const result = tokenizeIncremental(
        grammar,
        msg.bufId,
        msg.scopeName,
        msg.lines || [],
      );
      send({ id: msg.id, type: "ok", ...result });
      return;
    }

    if (msg.type === "tokenizeRange") {
      const grammar = await getGrammar(msg.scopeName);
      if (!grammar) {
        send({
          id: msg.id,
          type: "error",
          message: `no grammar for scope ${msg.scopeName}`,
        });
        return;
      }
      // No cached base (e.g. after a drop): caller must fall back to a full
      // tokenize. Signal the error so the client retries with `tokenize`.
      if (!bufferState.has(msg.bufId)) {
        send({
          id: msg.id,
          type: "error",
          message: "no cached buffer state for range tokenize",
        });
        return;
      }
      const result = tokenizeRange(
        grammar,
        msg.bufId,
        msg.scopeName,
        msg.startRow,
        msg.endRow,
        msg.newEndRow,
        msg.lines || [],
      );
      if (!result) {
        send({ id: msg.id, type: "error", message: "range tokenize failed (stale cache)" });
        return;
      }
      send({ id: msg.id, type: "ok", ...result });
      return;
    }

    send({ id: msg.id, type: "error", message: `unknown type: ${msg.type}` });
  }

  // A full-buffer request spans many chunks. Search for the newline only in
  // each new chunk and join the pieces once; rescanning an accumulated string
  // from the start on every chunk is quadratic in the message size.
  let pieces = [];
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    let from = 0;
    let nl;
    while ((nl = chunk.indexOf("\n", from)) !== -1) {
      pieces.push(chunk.slice(from, nl));
      const raw = pieces.join("");
      pieces = [];
      from = nl + 1;
      if (!raw.trim()) {
        continue;
      }
      let msg;
      try {
        msg = JSON.parse(raw);
      } catch (err) {
        send({ type: "error", message: `bad json: ${err.message}` });
        continue;
      }
      // Errors inside a single request must not kill the process.
      handle(msg).catch((err) => {
        send({ id: msg && msg.id, type: "error", message: String(err && err.message) });
      });
    }
    if (from < chunk.length) {
      pieces.push(chunk.slice(from));
    }
  });
  process.stdin.on("end", () => process.exit(0));

  send({ type: "ready", colorMap });
}

main().catch((err) => {
  send({ type: "fatal", message: String(err && err.stack) });
  process.exit(1);
});

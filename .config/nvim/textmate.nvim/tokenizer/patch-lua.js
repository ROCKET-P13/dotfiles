// The upstream Lua grammar leaves table braces, commas, semicolons, member-access
// dots/colons, and call parens/brackets unscoped, so they render in the default
// foreground while other languages (e.g. TypeScript) render the same punctuation
// with the theme's `punctuation` color.
//
// This appends a rule that scopes them the way the TypeScript grammar does:
//   { }  -> punctuation.definition.block        (punctuation color)
//   ,    -> punctuation.separator.comma         (punctuation color)
//   ;    -> punctuation.terminator.statement    (punctuation color)
//   . :  -> punctuation.accessor                (punctuation color)
//   ( )  -> meta.brace.round                    (default foreground, as in TS)
//   [ ]  -> meta.brace.square                   (default foreground, as in TS)
//
// It is the last top-level pattern, so it only matches where no other rule does:
// `..`/`...` operators, numbers, `[[` long strings, and `::labels::` keep their
// own scopes. Idempotent: fetch-grammars.js runs it after every download.

const fs = require("fs");

const MARKER = "punctuation";

const RULE = {
  patterns: [
    { match: "[{}]", name: "punctuation.definition.block.lua" },
    { match: ",", name: "punctuation.separator.comma.lua" },
    { match: ";", name: "punctuation.terminator.statement.lua" },
    { match: "(?<!\\.)\\.(?!\\.)|:(?!:)", name: "punctuation.accessor.lua" },
    { match: "[()]", name: "meta.brace.round.lua" },
    { match: "[\\[\\]]", name: "meta.brace.square.lua" },
  ],
};

function patch(text) {
  const grammar = JSON.parse(text);
  const include = { include: `#${MARKER}` };
  if (!grammar.patterns.some((p) => p.include === include.include)) {
    grammar.patterns.push(include);
  }
  grammar.repository[MARKER] = RULE;
  const next = JSON.stringify(grammar, null, "\t") + "\n";
  return next === text ? text : next;
}

function patchFile(filePath) {
  const text = fs.readFileSync(filePath, "utf8");
  const next = patch(text);
  if (next !== text) {
    fs.writeFileSync(filePath, next);
  }
  return next !== text;
}

module.exports = { patchFile, patch };

// The upstream C# grammar matches a method only when the return type and the
// method name are on the same line. A generic return type that csharpier wraps,
//
//     private async Task<
//         ILookup<(long ItemId, string Abbreviation), UomInfo>
//     > BuildItemUomLookupAsync(...)
//
// never opens a method. field-declaration then matches `long ItemId` inside the
// tuple and swallows tokens until the next semicolon, and the method's closing
// brace pops the class. Everything after that line is highlighted in the wrong
// state.
//
// This adds a member rule that starts when a type's `<` is still unclosed at
// end of line, and finishes it as a method, property, or field once the `>`
// arrives.
//
// A tuple return type that csharpier wraps fails the same way:
//
//     internal static (
//         int quantityToCoverDemand,
//         int quantityToOrder
//     ) CalculateQuantityToOrder(...)
//
// so a second rule does the same for a tuple whose `(` is unclosed at end of
// line. Idempotent per rule: fetch-grammars.js runs it after every download.

const fs = require("fs");

const include = (marker) => `          <dict>
            <key>include</key>
            <string>#${marker}</string>
          </dict>
`;

// Shared shape of both rules: `begin` opens the split type, the body colors
// its contents with `bodyInclude`, and a `close` token followed by a name
// finishes it as a method, property, or field.
const rule = ({ marker, begin, close, closeScope, bodyInclude }) => `      <key>${marker}</key>
      <dict>
${begin}        <key>end</key>
        <string>(?&lt;=})|(?=;)</string>
        <key>patterns</key>
        <array>
          <dict>
            <key>begin</key>
            <string>(${close})\\s*(@?[_[:alpha:]][_[:alnum:]]*)\\s*(&lt;[^&lt;&gt;]*&gt;)?\\s*(?=\\()</string>
            <key>beginCaptures</key>
            <dict>
              <key>1</key>
              <dict>
                <key>name</key>
                <string>${closeScope}</string>
              </dict>
              <key>2</key>
              <dict>
                <key>name</key>
                <string>entity.name.function.cs</string>
              </dict>
              <key>3</key>
              <dict>
                <key>patterns</key>
                <array>
                  <dict>
                    <key>include</key>
                    <string>#type-parameter-list</string>
                  </dict>
                </array>
              </dict>
            </dict>
            <key>end</key>
            <string>(?&lt;=})|(?=;)</string>
            <key>patterns</key>
            <array>
              <dict>
                <key>include</key>
                <string>#comment</string>
              </dict>
              <dict>
                <key>include</key>
                <string>#parenthesized-parameter-list</string>
              </dict>
              <dict>
                <key>include</key>
                <string>#generic-constraints</string>
              </dict>
              <dict>
                <key>include</key>
                <string>#expression-body</string>
              </dict>
              <dict>
                <key>include</key>
                <string>#block</string>
              </dict>
            </array>
          </dict>
          <dict>
            <key>begin</key>
            <string>(${close})\\s*(@?[_[:alpha:]][_[:alnum:]]*)\\s*(?=\\{|=>)</string>
            <key>beginCaptures</key>
            <dict>
              <key>1</key>
              <dict>
                <key>name</key>
                <string>${closeScope}</string>
              </dict>
              <key>2</key>
              <dict>
                <key>name</key>
                <string>entity.name.variable.property.cs</string>
              </dict>
            </dict>
            <key>end</key>
            <string>(?&lt;=})|(?=;)</string>
            <key>patterns</key>
            <array>
              <dict>
                <key>include</key>
                <string>#comment</string>
              </dict>
              <dict>
                <key>include</key>
                <string>#property-accessors</string>
              </dict>
              <dict>
                <key>include</key>
                <string>#accessor-getter-expression</string>
              </dict>
              <dict>
                <key>include</key>
                <string>#variable-initializer</string>
              </dict>
            </array>
          </dict>
          <dict>
            <key>begin</key>
            <string>(${close})\\s*(@?[_[:alpha:]][_[:alnum:]]*)\\s*(?=,|;|=)</string>
            <key>beginCaptures</key>
            <dict>
              <key>1</key>
              <dict>
                <key>name</key>
                <string>${closeScope}</string>
              </dict>
              <key>2</key>
              <dict>
                <key>name</key>
                <string>entity.name.variable.field.cs</string>
              </dict>
            </dict>
            <key>end</key>
            <string>(?=;)</string>
            <key>patterns</key>
            <array>
              <dict>
                <key>name</key>
                <string>entity.name.variable.field.cs</string>
                <key>match</key>
                <string>@?[_[:alpha:]][_[:alnum:]]*</string>
              </dict>
              <dict>
                <key>include</key>
                <string>#punctuation-comma</string>
              </dict>
              <dict>
                <key>include</key>
                <string>#comment</string>
              </dict>
              <dict>
                <key>include</key>
                <string>#variable-initializer</string>
              </dict>
            </array>
          </dict>
          <dict>
            <key>include</key>
            <string>#comment</string>
          </dict>
          <dict>
            <key>include</key>
            <string>#preprocessor</string>
          </dict>
          <dict>
            <key>include</key>
            <string>#${bodyInclude}</string>
          </dict>
          <dict>
            <key>include</key>
            <string>#punctuation-comma</string>
          </dict>
        </array>
      </dict>
`;

const RULES = [
  {
    marker: "method-declaration-split-generic",
    // A (possibly dotted) type name, then a `<` not closed on this line.
    begin: `        <key>begin</key>
        <string>(@?[_[:alpha:]][_[:alnum:]]*(?:\\s*\\.\\s*@?[_[:alpha:]][_[:alnum:]]*)*)\\s*(&lt;)(?!(?:[^&lt;&gt;]|&lt;(?:[^&lt;&gt;]|&lt;(?:[^&lt;&gt;]|&lt;[^&lt;&gt;]*&gt;)*&gt;)*&gt;)*&gt;)</string>
        <key>beginCaptures</key>
        <dict>
          <key>1</key>
          <dict>
            <key>patterns</key>
            <array>
              <dict>
                <key>include</key>
                <string>#type</string>
              </dict>
            </array>
          </dict>
          <key>2</key>
          <dict>
            <key>name</key>
            <string>punctuation.definition.typeparameters.begin.cs</string>
          </dict>
        </dict>
`,
    close: "&gt;",
    closeScope: "punctuation.definition.typeparameters.end.cs",
    bodyInclude: "type",
  },
  {
    marker: "method-declaration-split-tuple",
    // A tuple type's `(` not closed on this line. Only reached at the start of
    // a member: constructors, methods, and attributes match earlier on the line.
    begin: `        <key>begin</key>
        <string>(?&lt;=^|\\s)(\\()(?!(?:[^()]|\\((?:[^()]|\\([^()]*\\))*\\))*\\))</string>
        <key>beginCaptures</key>
        <dict>
          <key>1</key>
          <dict>
            <key>name</key>
            <string>punctuation.parenthesis.open.cs</string>
          </dict>
        </dict>
`,
    close: "\\)",
    closeScope: "punctuation.parenthesis.close.cs",
    bodyInclude: "tuple-element",
  },
];

const METHOD_INCLUDE = `          <dict>
            <key>include</key>
            <string>#method-declaration</string>
          </dict>
`;

// Inserts `inc` directly before the `#method-declaration` include that follows
// `before`, so it lands after any rules already inserted there.
function insertBeforeMethod(text, before, inc) {
  const at = text.indexOf(before);
  if (at === -1) {
    throw new Error("csharp grammar anchor not found:\n" + before);
  }
  const m = text.indexOf(METHOD_INCLUDE, at + before.length);
  if (m === -1) {
    throw new Error("csharp grammar #method-declaration include not found after:\n" + before);
  }
  return text.slice(0, m) + inc + text.slice(m);
}

function patch(text) {
  for (const r of RULES) {
    if (text.includes(`<key>${r.marker}</key>`)) {
      continue;
    }
    for (const member of ["conversion-operator-declaration", "indexer-declaration"]) {
      text = insertBeforeMethod(
        text,
        `            <string>#${member}</string>
          </dict>
`,
        include(r.marker),
      );
    }
    const repo = "      <key>method-declaration</key>";
    const at = text.indexOf(repo);
    if (at === -1) {
      throw new Error("csharp grammar method-declaration repository key not found");
    }
    text = text.slice(0, at) + rule(r) + text.slice(at);
  }
  return text;
}

function patchFile(filePath) {
  const text = fs.readFileSync(filePath, "utf8");
  const next = patch(text);
  if (next !== text) {
    fs.writeFileSync(filePath, next);
  }
  return next !== text;
}

if (require.main === module) {
  const file = process.argv[2];
  if (!file) {
    console.error("usage: node patch-csharp.js <csharp.tmLanguage>");
    process.exit(1);
  }
  const changed = patchFile(file);
  console.log(changed ? "patched " + file : "already patched " + file);
}

module.exports = { patchFile, patch };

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
// arrives. Idempotent: fetch-grammars.js runs it after every download.

const fs = require("fs");

const MARKER = "method-declaration-split-generic";

const INCLUDE = `          <dict>
            <key>include</key>
            <string>#${MARKER}</string>
          </dict>
`;

const RULE = `      <key>${MARKER}</key>
      <dict>
        <key>begin</key>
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
        <key>end</key>
        <string>(?&lt;=})|(?=;)</string>
        <key>patterns</key>
        <array>
          <dict>
            <key>begin</key>
            <string>(&gt;)\\s*(@?[_[:alpha:]][_[:alnum:]]*)\\s*(&lt;[^&lt;&gt;]*&gt;)?\\s*(?=\\()</string>
            <key>beginCaptures</key>
            <dict>
              <key>1</key>
              <dict>
                <key>name</key>
                <string>punctuation.definition.typeparameters.end.cs</string>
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
            <string>(&gt;)\\s*(@?[_[:alpha:]][_[:alnum:]]*)\\s*(?=\\{|=>)</string>
            <key>beginCaptures</key>
            <dict>
              <key>1</key>
              <dict>
                <key>name</key>
                <string>punctuation.definition.typeparameters.end.cs</string>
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
            <string>(&gt;)\\s*(@?[_[:alpha:]][_[:alnum:]]*)\\s*(?=,|;|=)</string>
            <key>beginCaptures</key>
            <dict>
              <key>1</key>
              <dict>
                <key>name</key>
                <string>punctuation.definition.typeparameters.end.cs</string>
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
            <string>#type</string>
          </dict>
          <dict>
            <key>include</key>
            <string>#punctuation-comma</string>
          </dict>
        </array>
      </dict>
`;

const METHOD_INCLUDE = `          <dict>
            <key>include</key>
            <string>#method-declaration</string>
          </dict>
`;

function insertBeforeMethod(text, before) {
  const anchor = before + METHOD_INCLUDE;
  const at = text.indexOf(anchor);
  if (at === -1) {
    throw new Error("csharp grammar anchor not found:\n" + before);
  }
  return text.slice(0, at + before.length) + INCLUDE + text.slice(at + before.length);
}

function patch(text) {
  if (text.includes(MARKER)) {
    return text;
  }
  text = insertBeforeMethod(
    text,
    `            <string>#conversion-operator-declaration</string>
          </dict>
`,
  );
  text = insertBeforeMethod(
    text,
    `            <string>#indexer-declaration</string>
          </dict>
`,
  );
  const repo = "      <key>method-declaration</key>";
  const at = text.indexOf(repo);
  if (at === -1) {
    throw new Error("csharp grammar method-declaration repository key not found");
  }
  return text.slice(0, at) + RULE + text.slice(at);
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

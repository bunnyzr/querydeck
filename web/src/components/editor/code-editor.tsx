import { useEffect, useMemo, useRef } from "react";
import { basicSetup } from "codemirror";
import { Compartment, EditorState, Prec, type Extension } from "@codemirror/state";
import { EditorView, keymap, placeholder } from "@codemirror/view";
import { indentWithTab } from "@codemirror/commands";
import {
  autocompletion,
  type CompletionContext,
  type CompletionResult,
  type CompletionSource,
} from "@codemirror/autocomplete";
import {
  HighlightStyle,
  StreamLanguage,
  syntaxHighlighting,
} from "@codemirror/language";
import { sql, MySQL, PostgreSQL } from "@codemirror/lang-sql";
import { json, jsonParseLinter } from "@codemirror/lang-json";
import { linter } from "@codemirror/lint";
import { tags } from "@lezer/highlight";
import type { SourceType } from "@/api/types";
import { REDIS_COMMANDS } from "@/lib/redis-commands";
import { formatSQL } from "@/lib/sql-format";

type EditorLanguage = "sql" | "json" | "redis";

interface RedisState {
  atLineStart: boolean;
}

const redisLanguage = StreamLanguage.define<RedisState>({
  name: "redis",
  startState: () => ({ atLineStart: true }),
  token(stream, state) {
    if (stream.sol()) {
      state.atLineStart = true;
    }
    if (stream.eatSpace()) {
      return null;
    }
    if (stream.peek() === "#" && state.atLineStart) {
      state.atLineStart = false;
      stream.skipToEnd();
      return "comment";
    }
    if (state.atLineStart) {
      state.atLineStart = false;
      if (stream.match(/^[A-Za-z][A-Za-z0-9._-]*/)) {
        return "keyword";
      }
    }
    if (stream.match(/^"(?:[^"\\]|\\.)*"?/)) {
      return "string";
    }
    if (stream.match(/^'(?:[^'\\]|\\.)*'?/)) {
      return "string";
    }
    if (stream.match(/^-?\d+(?:\.\d+)?/)) {
      return "number";
    }
    if (stream.match(/^[^\s]+/)) {
      return "variableName";
    }
    stream.next();
    return null;
  },
});

const redisCompletionSource: CompletionSource = (
  context: CompletionContext,
): CompletionResult | null => {
  const word = context.matchBefore(/[A-Za-z][A-Za-z0-9]*$/);
  if (!word) {
    return null;
  }

  const line = context.state.doc.lineAt(word.from);
  const before = line.text.slice(0, word.from - line.from);
  if (before.trim() !== "") {
    return null;
  }

  return {
    from: word.from,
    options: REDIS_COMMANDS.map((command) => ({
      label: command.name,
      type: "keyword",
      detail: command.group,
      info: command.usage,
      apply: command.name,
    })),
    validFor: /^[A-Za-z0-9]*$/,
  };
};

const highlightStyle = HighlightStyle.define([
  { tag: tags.keyword, color: "var(--syn-keyword)" },
  { tag: [tags.name, tags.propertyName, tags.variableName], color: "var(--syn-variable)" },
  { tag: [tags.function(tags.variableName), tags.labelName], color: "var(--syn-function)" },
  { tag: [tags.number, tags.integer, tags.float, tags.bool, tags.atom], color: "var(--syn-number)" },
  { tag: [tags.string, tags.special(tags.string), tags.regexp], color: "var(--syn-string)" },
  {
    tag: [tags.typeName, tags.className, tags.namespace, tags.annotation],
    color: "var(--syn-type)",
  },
  { tag: [tags.comment, tags.meta], color: "var(--syn-comment)", fontStyle: "italic" },
  { tag: [tags.operator, tags.operatorKeyword, tags.escape], color: "var(--syn-keyword)" },
  { tag: tags.invalid, color: "var(--syn-invalid)" },
  { tag: tags.link, color: "var(--accent)", textDecoration: "underline" },
  { tag: tags.strong, fontWeight: "600" },
  { tag: tags.emphasis, fontStyle: "italic" },
]);

const editorTheme = EditorView.theme({
  "&": {
    height: "100%",
    backgroundColor: "transparent",
    color: "var(--fg)",
  },
  ".cm-scroller": {
    fontFamily: "var(--font-mono)",
    lineHeight: "1.7",
  },
  ".cm-content": {
    caretColor: "var(--accent)",
    minHeight: "100%",
  },
  ".cm-cursor, .cm-dropCursor": {
    borderLeftColor: "var(--accent)",
  },
  ".cm-gutters": {
    backgroundColor: "transparent",
    color: "var(--fg-faint)",
    borderRight: "1px solid var(--line)",
  },
  ".cm-activeLineGutter": {
    backgroundColor: "transparent",
    color: "var(--fg-muted)",
  },
  ".cm-activeLine": {
    backgroundColor: "color-mix(in oklab, var(--fg) 3%, transparent)",
  },
  ".cm-selectionBackground, &.cm-focused .cm-selectionBackground": {
    backgroundColor: "color-mix(in oklab, var(--accent) 20%, transparent)",
  },
  ".cm-panels": {
    backgroundColor: "var(--bg-raised)",
    color: "var(--fg)",
  },
  ".cm-tooltip": {
    borderColor: "var(--line)",
    backgroundColor: "var(--bg-overlay)",
    color: "var(--fg)",
  },
  ".cm-tooltip-autocomplete ul li[aria-selected]": {
    backgroundColor: "var(--bg-selected)",
    color: "var(--fg)",
  },
});

function buildLanguage(
  language: EditorLanguage,
  sourceType: SourceType,
  completion: CompletionSource | undefined,
  lintJSON: boolean,
): Extension {
  switch (language) {
    case "sql": {
      const dialect = sourceType === "mysql" ? MySQL : PostgreSQL;
      const extensions: Extension[] = [sql({ dialect, upperCaseKeywords: true })];
      if (completion) {
        extensions.push(dialect.language.data.of({ autocomplete: completion }));
      }
      return extensions;
    }
    case "redis":
      return [
        redisLanguage,
        autocompletion({
          activateOnTyping: true,
          override: [redisCompletionSource],
        }),
      ];
    case "json": {
      const extensions: Extension[] = [json()];
      if (lintJSON) {
        extensions.push(linter(jsonParseLinter()));
      }
      return extensions;
    }
  }
}

interface CodeEditorProps {
  value: string;
  onChange: (value: string) => void;
  language: EditorLanguage;
  sourceType: SourceType;
  onRun: (selection: string) => void;
  onRegisterSelection?: (getter: (() => string) | null) => void;
  onRegisterFormat?: (formatter: (() => Promise<string | null>) | null) => void;
  placeholderText?: string;
  wrap?: boolean;
  lintJSON?: boolean;
  ariaLabel: string;
  completion?: CompletionSource;
}

export function CodeEditor({
  value,
  onChange,
  language,
  sourceType,
  onRun,
  onRegisterSelection,
  onRegisterFormat,
  placeholderText,
  wrap = false,
  lintJSON = false,
  ariaLabel,
  completion,
}: CodeEditorProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const compartmentRef = useRef(new Compartment());
  const valueRef = useRef(value);
  const onChangeRef = useRef(onChange);
  const onRunRef = useRef(onRun);
  const onRegisterRef = useRef(onRegisterSelection);
  const onRegisterFormatRef = useRef(onRegisterFormat);

  useEffect(() => {
    onChangeRef.current = onChange;
    onRunRef.current = onRun;
    onRegisterRef.current = onRegisterSelection;
    onRegisterFormatRef.current = onRegisterFormat;
  }, [onChange, onRegisterFormat, onRegisterSelection, onRun]);

  const languageExtension = useMemo(
    () => buildLanguage(language, sourceType, completion, lintJSON),
    [language, sourceType, completion, lintJSON],
  );

  useEffect(() => {
    valueRef.current = value;
    const view = viewRef.current;
    if (!view) {
      return;
    }

    const current = view.state.doc.toString();
    if (current !== value) {
      view.dispatch({
        changes: { from: 0, to: current.length, insert: value },
      });
    }
  }, [value]);

  useEffect(() => {
    if (!containerRef.current) {
      return;
    }

    const state = EditorState.create({
      doc: valueRef.current,
      extensions: [
        basicSetup,
        EditorState.tabSize.of(2),
        compartmentRef.current.of(buildLanguage(language, sourceType, undefined, lintJSON)),
        editorTheme,
        syntaxHighlighting(highlightStyle),
        wrap ? EditorView.lineWrapping : [],
        // Run must outrank the editor defaults, which bind Mod-Enter to
        // inserting a blank line.
        Prec.highest(
          keymap.of([
            {
              key: "Mod-Enter",
              preventDefault: true,
              run: (view) => {
                const range = view.state.selection.main;
                const selection = range.empty ? "" : view.state.sliceDoc(range.from, range.to);
                onRunRef.current(selection);
                return true;
              },
            },
          ]),
        ),
        keymap.of([indentWithTab]),
        EditorView.updateListener.of((update) => {
          if (!update.docChanged) {
            return;
          }
          const next = update.state.doc.toString();
          valueRef.current = next;
          onChangeRef.current(next);
        }),
        EditorView.contentAttributes.of({
          "aria-label": ariaLabel,
          "aria-multiline": "true",
          spellcheck: "false",
          autocapitalize: "off",
          autocomplete: "off",
          translate: "no",
        }),
        placeholderText ? placeholder(placeholderText) : [],
      ],
    });

    const view = new EditorView({ state, parent: containerRef.current });
    viewRef.current = view;

    const getter = () => {
      const range = view.state.selection.main;
      return range.empty ? "" : view.state.sliceDoc(range.from, range.to);
    };
    onRegisterRef.current?.(getter);

    if (language === "sql") {
      const formatter = async () => {
        const initialRange = view.state.selection.main;
        const initialSource = initialRange.empty
          ? view.state.doc.toString()
          : view.state.sliceDoc(initialRange.from, initialRange.to);
        if (!initialSource.trim()) {
          return "Enter SQL to format.";
        }

        try {
          const formatted = await formatSQL(initialSource, sourceType);
          const range = view.state.selection.main;
          const source = range.empty
            ? view.state.doc.toString()
            : view.state.sliceDoc(range.from, range.to);

          if (
            viewRef.current !== view ||
            range.from !== initialRange.from ||
            range.to !== initialRange.to ||
            source !== initialSource
          ) {
            return null;
          }

          if (formatted !== initialSource) {
            const from = range.empty ? 0 : range.from;
            const to = range.empty ? view.state.doc.length : range.to;
            view.dispatch({
              changes: { from, to, insert: formatted },
              selection: { anchor: from, head: from + formatted.length },
            });
            view.focus();
          }
          return null;
        } catch (error) {
          return error instanceof Error ? error.message : "Could not format SQL.";
        }
      };
      onRegisterFormatRef.current?.(formatter);
    }

    return () => {
      onRegisterRef.current?.(null);
      onRegisterFormatRef.current?.(null);
      view.destroy();
      viewRef.current = null;
    };
    // The editor is keyed per tab by the parent; schema changes are applied
    // through the language compartment below.
  }, [ariaLabel, language, lintJSON, placeholderText, sourceType, wrap]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) {
      return;
    }
    view.dispatch({
      effects: compartmentRef.current.reconfigure(languageExtension),
    });
  }, [languageExtension]);

  return <div ref={containerRef} className="h-full min-h-0 w-full overflow-hidden" />;
}

import { useEffect, useRef } from "react";
import "monaco-editor/esm/vs/basic-languages/javascript/javascript.contribution";
import { CodeEditor, type OnMount } from "../code/CodeEditor";

const MONACO_LANG: Record<string, string> = {
  python: "python",
  c: "c",
  cpp: "cpp",
  java: "java",
  javascript: "javascript",
};

type Editor = Parameters<OnMount>[0];
type Monaco = Parameters<OnMount>[1];

/** Read-only submission viewer that highlights the lines the examiner is asking about. */
export function CodePanel({
  code,
  language,
  highlight,
  functions,
}: {
  code: string;
  language: string | null;
  highlight: { start: number; end: number } | null;
  functions?: { name: string; startLine: number; endLine: number }[];
}) {
  const editorRef = useRef<Editor | null>(null);
  const monacoRef = useRef<Monaco | null>(null);
  const decoRef = useRef<string[]>([]);

  const apply = () => {
    const editor = editorRef.current;
    const monaco = monacoRef.current;
    if (!editor || !monaco) return;
    decoRef.current = editor.deltaDecorations(
      decoRef.current,
      highlight
        ? [
            {
              range: new monaco.Range(highlight.start, 1, highlight.end, 1),
              options: {
                isWholeLine: true,
                className: "voice-code-highlight",
                linesDecorationsClassName: "voice-code-gutter",
              },
            },
          ]
        : [],
    );
    if (highlight) editor.revealLinesInCenterIfOutsideViewport(highlight.start, highlight.end);
  };

  useEffect(apply, [highlight?.start, highlight?.end]);

  return (
    <div className="flex flex-col h-full min-h-0 rounded-2xl border border-[#dedede] bg-white overflow-hidden">
      <style>{`.voice-code-highlight{background:rgba(250,204,21,.22)}.voice-code-gutter{background:#f59e0b;width:4px!important;margin-left:3px}`}</style>
      <div className="flex items-center justify-between gap-2 px-4 py-2.5 border-b border-[#dedede] bg-[#fafafa]">
        <span className="text-[12px] font-bold text-[#1a1917]">Submitted code</span>
        <span className="text-[11px] font-semibold uppercase tracking-wide text-[#6b6b6b]">{language ?? "plain text"}</span>
      </div>
      {highlight && (
        <div className="px-4 py-1.5 text-[11.5px] font-semibold text-amber-800 bg-amber-50 border-b border-amber-100" aria-live="polite">
          Examiner is asking about line{highlight.start === highlight.end ? ` ${highlight.start}` : `s ${highlight.start}–${highlight.end}`}
          {functions?.find((f) => highlight.start >= f.startLine && highlight.start <= f.endLine)
            ? ` · in ${functions.find((f) => highlight.start >= f.startLine && highlight.start <= f.endLine)?.name}()`
            : ""}
        </div>
      )}
      <div className="flex-1 min-h-[280px]">
        <CodeEditor
          value={code}
          language={MONACO_LANG[language ?? ""] ?? "plaintext"}
          readOnly
          height="100%"
          onMount={(editor, monaco) => {
            editorRef.current = editor;
            monacoRef.current = monaco;
            apply();
          }}
        />
      </div>
    </div>
  );
}

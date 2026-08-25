import { memo, type ComponentPropsWithoutRef } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeHighlight from 'rehype-highlight';
import { CodeBlock } from './CodeBlock';

/**
 * Markdown renderer for assistant output.
 *
 * `react-markdown` builds a React tree from an AST — it never sets
 * `dangerouslySetInnerHTML` — and raw HTML is not enabled, so model output
 * cannot inject markup or script into the page. That is the main reason this
 * component exists rather than a `marked` + `innerHTML` pair.
 */

interface MarkdownProps {
  content: string;
  /** Streaming text is re-rendered on every token; see the memo note below. */
  streaming?: boolean;
}

function extractLanguage(className?: string): string | null {
  const match = /language-([\w-]+)/.exec(className ?? '');
  return match ? match[1] : null;
}

export const Markdown = memo(
  function Markdown({ content }: MarkdownProps) {
    return (
      <div className="prose-atlas">
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          rehypePlugins={[[rehypeHighlight, { detect: true, ignoreMissing: true }]]}
          components={{
            pre({ children }) {
              // The <pre> wrapper is replaced by CodeBlock at the <code> level,
              // so this passes through to avoid nesting two <pre> elements.
              return <>{children}</>;
            },
            code({ className, children, ...props }: ComponentPropsWithoutRef<'code'>) {
              const language = extractLanguage(className);
              const isBlock = Boolean(language) || String(children).includes('\n');

              if (!isBlock) {
                return (
                  <code className={className} {...props}>
                    {children}
                  </code>
                );
              }

              return (
                <CodeBlock language={language}>
                  <span className={className}>{children}</span>
                </CodeBlock>
              );
            },
            a({ children, href, ...props }) {
              return (
                <a
                  href={href}
                  // `noopener` prevents the opened page reaching back through
                  // window.opener; `noreferrer` keeps the URL out of its logs.
                  target="_blank"
                  rel="noopener noreferrer nofollow"
                  {...props}
                >
                  {children}
                </a>
              );
            },
            table({ children, ...props }) {
              // Wide tables scroll inside their own box; the page never does.
              return (
                <div className="my-4 overflow-x-auto rounded-lg border border-line">
                  <table {...props}>{children}</table>
                </div>
              );
            },
          }}
        >
          {content}
        </ReactMarkdown>
      </div>
    );
  },
  // While streaming, the content string changes on every token and a re-render
  // is exactly what we want. Once settled, identical content skips the work.
  (prev, next) => prev.content === next.content && prev.streaming === next.streaming,
);

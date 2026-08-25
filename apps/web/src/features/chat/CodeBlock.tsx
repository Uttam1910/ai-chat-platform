import { memo, useCallback, useRef, useState, type ReactNode } from 'react';
import { Check, Copy } from 'lucide-react';
import { cn } from '@/lib/utils';

/**
 * Fenced code block.
 *
 * The copy button sits in a header bar rather than floating on hover, so it is
 * reachable by keyboard and visible on touch — a hover-only affordance simply
 * does not exist on a phone.
 */

interface CodeBlockProps {
  language: string | null;
  children: ReactNode;
}

export const CodeBlock = memo(function CodeBlock({ language, children }: CodeBlockProps) {
  const [copied, setCopied] = useState(false);
  const preRef = useRef<HTMLPreElement>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const copy = useCallback(async () => {
    const text = preRef.current?.textContent ?? '';
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard access can be denied; selecting the text still works.
    }
  }, []);

  return (
    <div className="group/code my-4 overflow-hidden rounded-lg border border-line bg-code-bg">
      <div className="flex h-9 items-center justify-between border-b border-line px-3">
        <span className="font-mono text-[11px] font-medium uppercase tracking-wide text-quaternary">
          {language || 'code'}
        </span>
        <button
          type="button"
          onClick={copy}
          className={cn(
            'inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[11.5px] font-medium',
            'text-tertiary transition-colors hover:bg-surface-hover hover:text-primary',
          )}
        >
          {copied ? (
            <>
              <Check className="size-3 text-success" aria-hidden />
              Copied
            </>
          ) : (
            <>
              <Copy className="size-3" aria-hidden />
              Copy
            </>
          )}
          <span className="sr-only">{language ? `${language} code block` : 'code block'}</span>
        </button>
      </div>
      <pre
        ref={preRef}
        // `tabIndex` makes a horizontally scrolling block keyboard-scrollable.
        tabIndex={0}
        className="overflow-x-auto p-4 text-[13px] leading-[1.65]"
      >
        <code className="font-mono">{children}</code>
      </pre>
    </div>
  );
});

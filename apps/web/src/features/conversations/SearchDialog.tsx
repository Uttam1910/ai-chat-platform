import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { MessageSquare, Pin, Search as SearchIcon } from 'lucide-react';
import { Dialog, DialogContent } from '@/components/ui/Dialog';
import { EmptyState, Spinner } from '@/components/ui/Feedback';
import { cn, formatRelativeTime } from '@/lib/utils';
import { useUiStore } from '@/stores/ui';
import { useSearch } from './useConversations';

/**
 * Conversation search.
 *
 * Every query runs in Postgres. The client sends the string and renders what
 * comes back — it never holds a corpus to filter locally, which would neither
 * scale nor be appropriate for other people's message content.
 *
 * The list is a keyboard-first combobox: arrows move, Enter opens, Escape
 * closes, and the active option is announced via `aria-activedescendant`.
 */

const DEBOUNCE_MS = 180;

function highlight(snippet: string): { __html: string } {
  // The snippet comes from `ts_headline`, which emits only <mark> tags around
  // text it has already escaped. Nothing else in it is interpreted as markup.
  const escaped = snippet
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/&lt;mark&gt;/g, '<mark>')
    .replace(/&lt;\/mark&gt;/g, '</mark>');
  return { __html: escaped };
}

export function SearchDialog() {
  const open = useUiStore((state) => state.searchOpen);
  const setOpen = useUiStore((state) => state.setSearchOpen);
  const navigate = useNavigate();

  const [input, setInput] = useState('');
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const listRef = useRef<HTMLUListElement>(null);

  useEffect(() => {
    const timer = setTimeout(() => setQuery(input), DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [input]);

  useEffect(() => {
    if (!open) {
      setInput('');
      setQuery('');
      setActiveIndex(0);
    }
  }, [open]);

  const { data: results = [], isFetching } = useSearch(query);

  useEffect(() => setActiveIndex(0), [results]);

  const activeId = useMemo(
    () => (results[activeIndex] ? `search-option-${results[activeIndex].conversationId}` : undefined),
    [results, activeIndex],
  );

  const openResult = (conversationId: string) => {
    setOpen(false);
    navigate(`/c/${conversationId}`);
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        showClose={false}
        className="top-[12vh] max-w-xl translate-y-0 p-0"
        aria-label="Search conversations"
        onOpenAutoFocus={(event) => {
          // Focus the input rather than the dialog itself, so typing works
          // immediately without an extra Tab.
          event.preventDefault();
          (event.currentTarget as HTMLElement)
            .querySelector<HTMLInputElement>('input[type="search"]')
            ?.focus();
        }}
      >
        <div className="flex items-center gap-2.5 border-b border-line px-4">
          <SearchIcon className="size-4 shrink-0 text-quaternary" aria-hidden />
          <input
            type="search"
            role="combobox"
            aria-expanded={results.length > 0}
            aria-controls="search-results"
            aria-activedescendant={activeId}
            aria-label="Search conversations and messages"
            autoComplete="off"
            value={input}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown') {
                event.preventDefault();
                setActiveIndex((index) => Math.min(index + 1, results.length - 1));
              } else if (event.key === 'ArrowUp') {
                event.preventDefault();
                setActiveIndex((index) => Math.max(index - 1, 0));
              } else if (event.key === 'Enter' && results[activeIndex]) {
                event.preventDefault();
                openResult(results[activeIndex].conversationId);
              }
            }}
            placeholder="Search titles and messages…"
            className="h-12 flex-1 bg-transparent text-[14px] text-primary outline-none placeholder:text-quaternary [&::-webkit-search-cancel-button]:hidden"
          />
          {isFetching ? <Spinner className="size-3.5" /> : null}
        </div>

        <div className="max-h-[min(24rem,50vh)] overflow-y-auto p-1.5">
          {query.trim().length < 2 ? (
            <EmptyState
              title="Search your conversations"
              description="Type at least two characters. Titles and message contents are both searched."
              className="py-8"
            />
          ) : results.length === 0 && !isFetching ? (
            <EmptyState
              title="No matches"
              description={`Nothing found for “${query}”.`}
              className="py-8"
            />
          ) : (
            <ul id="search-results" role="listbox" ref={listRef} aria-label="Search results">
              {results.map((hit, index) => (
                <li key={hit.conversationId}>
                  <button
                    type="button"
                    id={`search-option-${hit.conversationId}`}
                    role="option"
                    aria-selected={index === activeIndex}
                    onMouseEnter={() => setActiveIndex(index)}
                    onClick={() => openResult(hit.conversationId)}
                    className={cn(
                      'flex w-full items-start gap-3 rounded-lg px-2.5 py-2 text-left transition-colors',
                      index === activeIndex ? 'bg-surface-hover' : 'hover:bg-surface-hover',
                    )}
                  >
                    <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-md bg-surface-active">
                      {hit.pinned ? (
                        <Pin className="size-3 text-quaternary" aria-hidden />
                      ) : (
                        <MessageSquare className="size-3 text-quaternary" aria-hidden />
                      )}
                    </span>

                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline justify-between gap-3">
                        <span className="truncate text-[13px] font-medium text-primary">{hit.title}</span>
                        <span className="shrink-0 text-[11px] text-quaternary">
                          {formatRelativeTime(hit.lastMessageAt)}
                        </span>
                      </span>
                      {hit.snippet ? (
                        <span
                          className="mt-0.5 block truncate text-[12px] text-tertiary"
                          dangerouslySetInnerHTML={highlight(hit.snippet)}
                        />
                      ) : (
                        <span className="mt-0.5 block text-[12px] text-quaternary">Title match</span>
                      )}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="flex items-center gap-3 border-t border-line px-4 py-2 text-[11px] text-quaternary">
          <span>↑↓ to navigate</span>
          <span>↵ to open</span>
          <span>esc to close</span>
        </div>
      </DialogContent>
    </Dialog>
  );
}

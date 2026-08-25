import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Archive,
  ArchiveRestore,
  Copy,
  Download,
  Eraser,
  MoreHorizontal,
  Pin,
  PinOff,
  Trash2,
} from 'lucide-react';
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '@/components/ui/Menu';
import { cn } from '@/lib/utils';
import type { Conversation } from '@/types/api';
import { conversationApi } from './conversation.api';

interface ConversationItemProps {
  conversation: Conversation;
  active: boolean;
  onRename: (title: string) => void;
  onTogglePin: () => void;
  onToggleArchive: () => void;
  onDuplicate: () => void;
  onClear: () => void;
  onDelete: () => void;
  onNavigate?: () => void;
}

export function ConversationItem({
  conversation,
  active,
  onRename,
  onTogglePin,
  onToggleArchive,
  onDuplicate,
  onClear,
  onDelete,
  onNavigate,
}: ConversationItemProps) {
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState(conversation.title);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (renaming) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [renaming]);

  useEffect(() => {
    if (!renaming) setDraft(conversation.title);
  }, [conversation.title, renaming]);

  const commit = () => {
    const next = draft.trim();
    setRenaming(false);
    if (next && next !== conversation.title) onRename(next);
    else setDraft(conversation.title);
  };

  if (renaming) {
    return (
      <div className="px-2">
        <input
          ref={inputRef}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              commit();
            }
            if (event.key === 'Escape') {
              event.preventDefault();
              setDraft(conversation.title);
              setRenaming(false);
            }
          }}
          aria-label="Conversation title"
          className={cn(
            'h-8 w-full rounded-lg border border-accent bg-surface px-2.5',
            'text-[13px] text-primary outline-none ring-2 ring-accent/25',
          )}
        />
      </div>
    );
  }

  return (
    <div
      className={cn(
        'group/item relative mx-2 flex h-8 items-center rounded-lg transition-colors',
        active ? 'bg-surface-active' : 'hover:bg-surface-hover',
      )}
    >
      <Link
        to={`/c/${conversation.id}`}
        onClick={onNavigate}
        aria-current={active ? 'page' : undefined}
        className={cn(
          'flex min-w-0 flex-1 items-center gap-1.5 rounded-lg px-2.5 py-1.5',
          'text-[13px] leading-none outline-none',
          active ? 'font-medium text-primary' : 'text-secondary',
        )}
      >
        {conversation.pinned ? (
          <Pin className="size-3 shrink-0 text-quaternary" aria-label="Pinned" />
        ) : null}
        <span className="truncate">{conversation.title}</span>
      </Link>

      <Menu>
        <MenuTrigger asChild>
          <button
            type="button"
            className={cn(
              'mr-1 inline-flex size-6 shrink-0 items-center justify-center rounded-md',
              'text-quaternary transition-all hover:bg-surface-active hover:text-primary',
              // Hidden until hover on pointer devices, always present otherwise.
              'opacity-100 md:opacity-0 md:group-hover/item:opacity-100 md:focus-visible:opacity-100',
              'data-[state=open]:opacity-100',
            )}
          >
            <MoreHorizontal className="size-3.5" aria-hidden />
            <span className="sr-only">Options for {conversation.title}</span>
          </button>
        </MenuTrigger>

        <MenuContent align="end">
          <MenuItem onSelect={() => setTimeout(() => setRenaming(true), 0)}>Rename</MenuItem>
          <MenuItem onSelect={onTogglePin}>
            {conversation.pinned ? <PinOff className="size-3.5" aria-hidden /> : <Pin className="size-3.5" aria-hidden />}
            {conversation.pinned ? 'Unpin' : 'Pin'}
          </MenuItem>
          <MenuItem onSelect={onDuplicate}>
            <Copy className="size-3.5" aria-hidden />
            Duplicate
          </MenuItem>

          <MenuSeparator />

          <MenuItem asChild>
            <a href={conversationApi.exportUrl(conversation.id, 'markdown')} download>
              <Download className="size-3.5" aria-hidden />
              Export as Markdown
            </a>
          </MenuItem>
          <MenuItem asChild>
            <a href={conversationApi.exportUrl(conversation.id, 'json')} download>
              <Download className="size-3.5" aria-hidden />
              Export as JSON
            </a>
          </MenuItem>

          <MenuSeparator />

          <MenuItem onSelect={onToggleArchive}>
            {conversation.status === 'ARCHIVED' ? (
              <ArchiveRestore className="size-3.5" aria-hidden />
            ) : (
              <Archive className="size-3.5" aria-hidden />
            )}
            {conversation.status === 'ARCHIVED' ? 'Unarchive' : 'Archive'}
          </MenuItem>
          <MenuItem onSelect={onClear}>
            <Eraser className="size-3.5" aria-hidden />
            Clear messages
          </MenuItem>
          <MenuItem destructive onSelect={onDelete}>
            <Trash2 className="size-3.5" aria-hidden />
            Delete
          </MenuItem>
        </MenuContent>
      </Menu>
    </div>
  );
}

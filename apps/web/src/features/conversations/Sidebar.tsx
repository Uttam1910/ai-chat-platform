import { useMemo, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import {
  Archive,
  ChevronsLeft,
  LogOut,
  MessageSquarePlus,
  PanelLeft,
  Search,
  Settings,
} from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Avatar } from '@/components/ui/Avatar';
import { Tooltip } from '@/components/ui/Tooltip';
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '@/components/ui/Menu';
import { ConversationListSkeleton, EmptyState, ErrorState } from '@/components/ui/Feedback';
import { BUCKET_ORDER, cn, shortcut, timeBucket } from '@/lib/utils';
import { errorMessage } from '@/lib/api';
import { useUiStore } from '@/stores/ui';
import { useLogout } from '@/features/auth/useAuth';
import { useGuestStatus } from '@/features/guest/useGuest';
import type { Conversation, User } from '@/types/api';
import { ConversationItem } from './ConversationItem';
import {
  useClearConversation,
  useConversations,
  useDeleteConversation,
  useDuplicateConversation,
  useUpdateConversation,
  type ConversationFilter,
} from './useConversations';

/**
 * The sidebar.
 *
 * Conversations are grouped by recency rather than shown as one flat list —
 * "Today / Yesterday / Previous 7 days" is how people actually remember a
 * conversation they had, and it gives the eye somewhere to rest.
 */

interface SidebarProps {
  /** Null for a guest. */
  user: User | null;
  onNavigate?: () => void;
}

export function Sidebar({ user, onNavigate }: SidebarProps) {
  const isGuest = user === null;
  const { id: activeId } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const [filter, setFilter] = useState<ConversationFilter>('all');

  const toggleSidebar = useUiStore((state) => state.toggleSidebar);
  const setSearchOpen = useUiStore((state) => state.setSearchOpen);
  const setSettingsOpen = useUiStore((state) => state.setSettingsOpen);

  // A guest has no conversations until their first message mints a session.
  const guest = useGuestStatus(isGuest);
  const canListConversations = !isGuest || Boolean(guest.data?.active);
  const { data, isLoading, isError, error, refetch } = useConversations(
    filter,
    canListConversations,
  );
  const update = useUpdateConversation();
  const remove = useDeleteConversation();
  const clear = useClearConversation();
  const duplicate = useDuplicateConversation();
  const logout = useLogout();

  const grouped = useMemo(() => {
    const buckets = new Map<string, Conversation[]>();
    const pinned: Conversation[] = [];

    for (const conversation of data?.items ?? []) {
      if (conversation.pinned) {
        pinned.push(conversation);
        continue;
      }
      const bucket = timeBucket(conversation.lastMessageAt ?? conversation.updatedAt);
      const list = buckets.get(bucket) ?? [];
      list.push(conversation);
      buckets.set(bucket, list);
    }

    const ordered: [string, Conversation[]][] = [];
    if (pinned.length > 0) ordered.push(['Pinned', pinned]);
    for (const bucket of BUCKET_ORDER) {
      const list = buckets.get(bucket);
      if (list?.length) ordered.push([bucket, list]);
    }
    return ordered;
  }, [data]);

  return (
    <div className="flex h-full flex-col bg-sidebar">
      {/* Brand + collapse */}
      <div className="flex h-14 shrink-0 items-center justify-between px-3">
        <div className="flex items-center gap-2 pl-1">
          <span
            className="flex size-6 items-center justify-center rounded-md bg-solid text-solid-text"
            aria-hidden
          >
            <span className="text-[11px] font-bold">A</span>
          </span>
          <span className="text-[14px] font-semibold tracking-tight text-primary">Atlas</span>
        </div>
        <Tooltip content="Collapse sidebar" shortcut={shortcut('B')}>
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={toggleSidebar}
            className="hidden md:inline-flex"
          >
            <ChevronsLeft className="size-4" aria-hidden />
            <span className="sr-only">Collapse sidebar</span>
          </Button>
        </Tooltip>
      </div>

      {/* Primary actions */}
      <div className="space-y-1 px-3 pb-2">
        <Button
          variant="secondary"
          className="w-full justify-start"
          onClick={() => {
            navigate('/');
            onNavigate?.();
          }}
        >
          <MessageSquarePlus className="size-4" aria-hidden />
          New chat
          <kbd className="ml-auto text-[10.5px] font-normal text-quaternary">{shortcut('K')}</kbd>
        </Button>

        {isGuest ? null : (
          <button
            type="button"
            onClick={() => setSearchOpen(true)}
            className={cn(
              'flex h-9 w-full items-center gap-2 rounded-lg px-3 text-[13px] text-tertiary',
              'transition-colors hover:bg-surface-hover hover:text-secondary',
            )}
          >
            <Search className="size-4" aria-hidden />
            Search conversations
            <kbd className="ml-auto text-[10.5px] text-quaternary">{shortcut('/')}</kbd>
          </button>
        )}
      </div>

      {/* Conversation list */}
      <nav aria-label="Conversations" className="min-h-0 flex-1 overflow-y-auto pb-2">
        {isLoading && canListConversations ? (
          <ConversationListSkeleton />
        ) : isError ? (
          <ErrorState
            title="Could not load conversations"
            message={errorMessage(error)}
            onRetry={() => void refetch()}
          />
        ) : grouped.length === 0 ? (
          <EmptyState
            title={filter === 'archived' ? 'No archived chats' : 'No conversations yet'}
            description={
              filter === 'archived'
                ? 'Archived conversations will appear here.'
                : isGuest
                  ? 'Chats you start are kept for this session.'
                  : 'Start a new chat to see it here.'
            }
          />
        ) : (
          grouped.map(([bucket, conversations]) => (
            <section key={bucket} className="mb-2">
              <h2 className="px-4 pb-1 pt-2 text-[11px] font-medium uppercase tracking-wide text-quaternary">
                {bucket}
              </h2>
              <ul className="space-y-px">
                {conversations.map((conversation) => (
                  <li key={conversation.id}>
                    <ConversationItem
                      conversation={conversation}
                      active={conversation.id === activeId}
                      onNavigate={onNavigate}
                      onRename={(title) => update.mutate({ id: conversation.id, title })}
                      onTogglePin={() =>
                        update.mutate({ id: conversation.id, pinned: !conversation.pinned })
                      }
                      onToggleArchive={() =>
                        update.mutate({
                          id: conversation.id,
                          archived: conversation.status !== 'ARCHIVED',
                        })
                      }
                      onDuplicate={() => duplicate.mutate(conversation.id)}
                      onClear={() => clear.mutate(conversation.id)}
                      onDelete={() => {
                        remove.mutate(conversation.id);
                        // Leaving the user on a deleted conversation would show
                        // a not-found screen for something they just removed.
                        if (conversation.id === activeId) navigate('/', { replace: true });
                      }}
                    />
                  </li>
                ))}
              </ul>
            </section>
          ))
        )}
      </nav>

      {/* Footer: account, or the conversion prompt for a guest */}
      <div className="shrink-0 border-t border-line p-2">
        {isGuest ? (
          <div className="space-y-2 p-1">
            <p className="text-[11.5px] leading-relaxed text-quaternary">
              Chats in this session are temporary. Create a free account to keep them.
            </p>
            <div className="flex gap-1.5">
              <Button variant="primary" size="sm" className="flex-1" asChild>
                <Link to="/register" state={{ from: location.pathname }}>
                  Create account
                </Link>
              </Button>
              <Button variant="ghost" size="sm" asChild>
                <Link to="/login" state={{ from: location.pathname }}>
                  Sign in
                </Link>
              </Button>
            </div>
          </div>
        ) : null}

        {isGuest ? null : (
          <button
            type="button"
            onClick={() => setFilter(filter === 'archived' ? 'all' : 'archived')}
            aria-pressed={filter === 'archived'}
            className={cn(
              'mb-1 flex h-8 w-full items-center gap-2 rounded-lg px-2.5 text-[12.5px] transition-colors',
              filter === 'archived'
                ? 'bg-surface-active text-primary'
                : 'text-tertiary hover:bg-surface-hover hover:text-secondary',
            )}
          >
            <Archive className="size-3.5" aria-hidden />
            {filter === 'archived' ? 'Showing archived' : 'Archived'}
          </button>
        )}

        {user ? (
        <Menu>
          <MenuTrigger asChild>
            <button
              type="button"
              className={cn(
                'flex w-full items-center gap-2.5 rounded-lg p-1.5 text-left transition-colors',
                'hover:bg-surface-hover',
              )}
            >
              <Avatar name={user.name} color={user.avatarColor} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-medium text-primary">{user.name}</span>
                <span className="block truncate text-[11px] text-quaternary">{user.email}</span>
              </span>
            </button>
          </MenuTrigger>

          <MenuContent align="start" side="top" className="w-[13.5rem]">
            <MenuItem onSelect={() => setSettingsOpen(true)}>
              <Settings className="size-3.5" aria-hidden />
              Settings
            </MenuItem>
            <MenuSeparator />
            <MenuItem
              onSelect={() => {
                logout.mutate(undefined, { onSettled: () => navigate('/login', { replace: true }) });
              }}
            >
              <LogOut className="size-3.5" aria-hidden />
              Sign out
            </MenuItem>
          </MenuContent>
        </Menu>
        ) : null}
      </div>
    </div>
  );
}

/** The rail shown when the sidebar is collapsed on desktop. */
export function CollapsedSidebarRail() {
  const toggleSidebar = useUiStore((state) => state.toggleSidebar);
  const setSearchOpen = useUiStore((state) => state.setSearchOpen);
  const navigate = useNavigate();

  return (
    <div className="flex h-full w-14 flex-col items-center gap-1 border-r border-line bg-sidebar py-3">
      <Tooltip content="Expand sidebar" side="right" shortcut={shortcut('B')}>
        <Button variant="ghost" size="icon" onClick={toggleSidebar}>
          <PanelLeft className="size-4" aria-hidden />
          <span className="sr-only">Expand sidebar</span>
        </Button>
      </Tooltip>
      <Tooltip content="New chat" side="right" shortcut={shortcut('K')}>
        <Button variant="ghost" size="icon" onClick={() => navigate('/')}>
          <MessageSquarePlus className="size-4" aria-hidden />
          <span className="sr-only">New chat</span>
        </Button>
      </Tooltip>
      <Tooltip content="Search" side="right" shortcut={shortcut('/')}>
        <Button variant="ghost" size="icon" onClick={() => setSearchOpen(true)}>
          <Search className="size-4" aria-hidden />
          <span className="sr-only">Search conversations</span>
        </Button>
      </Tooltip>
    </div>
  );
}

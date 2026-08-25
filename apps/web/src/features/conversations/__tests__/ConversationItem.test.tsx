import { describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ConversationItem } from '../ConversationItem';
import { renderWithProviders } from '@/test/utils';
import type { Conversation } from '@/types/api';

const conversation: Conversation = {
  id: '11111111-1111-4111-8111-111111111111',
  title: 'Postgres index strategy',
  titleIsCustom: true,
  status: 'ACTIVE',
  pinned: false,
  modelId: 'local-echo',
  projectId: null,
  messageCount: 4,
  lastMessageAt: new Date().toISOString(),
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

function setup(overrides: Partial<Conversation> = {}) {
  const handlers = {
    onRename: vi.fn(),
    onTogglePin: vi.fn(),
    onToggleArchive: vi.fn(),
    onDuplicate: vi.fn(),
    onClear: vi.fn(),
    onDelete: vi.fn(),
  };

  const utils = renderWithProviders(
    <ConversationItem conversation={{ ...conversation, ...overrides }} active={false} {...handlers} />,
  );
  return { ...utils, ...handlers };
}

describe('ConversationItem', () => {
  it('links to the conversation', () => {
    setup();
    expect(screen.getByRole('link', { name: /postgres index strategy/i })).toHaveAttribute(
      'href',
      `/c/${conversation.id}`,
    );
  });

  it('marks the active conversation for assistive technology', () => {
    renderWithProviders(
      <ConversationItem
        conversation={conversation}
        active
        onRename={vi.fn()}
        onTogglePin={vi.fn()}
        onToggleArchive={vi.fn()}
        onDuplicate={vi.fn()}
        onClear={vi.fn()}
        onDelete={vi.fn()}
      />,
    );
    expect(screen.getByRole('link')).toHaveAttribute('aria-current', 'page');
  });

  it('renames inline and commits on Enter', async () => {
    const user = userEvent.setup();
    const { onRename } = setup();

    await user.click(screen.getByRole('button', { name: /options for/i }));
    await user.click(await screen.findByRole('menuitem', { name: 'Rename' }));

    const input = await screen.findByRole('textbox', { name: /conversation title/i });
    await user.clear(input);
    await user.type(input, 'Index tuning notes{Enter}');

    expect(onRename).toHaveBeenCalledWith('Index tuning notes');
  });

  it('abandons a rename on Escape', async () => {
    const user = userEvent.setup();
    const { onRename } = setup();

    await user.click(screen.getByRole('button', { name: /options for/i }));
    await user.click(await screen.findByRole('menuitem', { name: 'Rename' }));

    const input = await screen.findByRole('textbox', { name: /conversation title/i });
    await user.type(input, ' changed{Escape}');

    expect(onRename).not.toHaveBeenCalled();
    expect(screen.getByText('Postgres index strategy')).toBeInTheDocument();
  });

  it('does not rename to an empty title', async () => {
    const user = userEvent.setup();
    const { onRename } = setup();

    await user.click(screen.getByRole('button', { name: /options for/i }));
    await user.click(await screen.findByRole('menuitem', { name: 'Rename' }));

    const input = await screen.findByRole('textbox', { name: /conversation title/i });
    await user.clear(input);
    await user.type(input, '   {Enter}');

    expect(onRename).not.toHaveBeenCalled();
  });

  it('offers pin, duplicate, archive, clear, export and delete', async () => {
    const user = userEvent.setup();
    setup();

    await user.click(screen.getByRole('button', { name: /options for/i }));

    for (const label of ['Rename', 'Pin', 'Duplicate', 'Archive', 'Clear messages', 'Delete']) {
      expect(await screen.findByRole('menuitem', { name: label })).toBeInTheDocument();
    }

    const markdownExport = await screen.findByRole('menuitem', { name: /export as markdown/i });
    expect(markdownExport).toHaveAttribute('href', `/api/conversations/${conversation.id}/export?format=markdown`);
    expect(markdownExport).toHaveAttribute('download');
  });

  it('reflects pinned state in the menu wording', async () => {
    const user = userEvent.setup();
    setup({ pinned: true });

    expect(screen.getByLabelText('Pinned')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /options for/i }));
    expect(await screen.findByRole('menuitem', { name: 'Unpin' })).toBeInTheDocument();
  });

  it('offers to unarchive an archived conversation', async () => {
    const user = userEvent.setup();
    setup({ status: 'ARCHIVED' });

    await user.click(screen.getByRole('button', { name: /options for/i }));
    expect(await screen.findByRole('menuitem', { name: 'Unarchive' })).toBeInTheDocument();
  });

  it('invokes delete from the menu', async () => {
    const user = userEvent.setup();
    const { onDelete } = setup();

    await user.click(screen.getByRole('button', { name: /options for/i }));
    await user.click(await screen.findByRole('menuitem', { name: 'Delete' }));

    expect(onDelete).toHaveBeenCalled();
  });
});

import { describe, expect, it, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MigrationPrompt } from '../MigrationPrompt';
import { renderWithProviders } from '@/test/utils';

/**
 * The sign-in migration offer.
 *
 * The behaviour worth protecting is that nothing moves without a click: a
 * shared machine's guest conversation must never attach itself to whoever
 * happens to sign in next.
 */

function mockFetch(response: unknown, status = 200) {
  const fetchMock = vi.fn<typeof fetch>(
    async () =>
      new Response(JSON.stringify(response), {
        status,
        headers: { 'Content-Type': 'application/json' },
      }),
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

beforeEach(() => {
  vi.unstubAllGlobals();
  document.cookie = 'atlas_csrf=test-token';
});

describe('MigrationPrompt', () => {
  it('describes what is on offer', () => {
    renderWithProviders(
      <MigrationPrompt pending={{ conversations: 2, messages: 7 }} onDismiss={vi.fn()} />,
    );

    expect(screen.getByRole('heading', { name: /save this session/i })).toBeInTheDocument();
    expect(screen.getByText(/2 conversations from before you signed in/i)).toBeInTheDocument();
    expect(screen.getByText(/with 7 messages/i)).toBeInTheDocument();
    // The reassurance that this is additive.
    expect(screen.getByText(/nothing already in your account is changed/i)).toBeInTheDocument();
  });

  it('uses the singular for one conversation', () => {
    renderWithProviders(
      <MigrationPrompt pending={{ conversations: 1, messages: 2 }} onDismiss={vi.fn()} />,
    );
    expect(screen.getByText(/1 conversation from before you signed in/i)).toBeInTheDocument();
  });

  it('renders nothing when there is nothing to claim', () => {
    const { container } = renderWithProviders(
      <MigrationPrompt pending={null} onDismiss={vi.fn()} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('migrates only when the user asks it to', async () => {
    const user = userEvent.setup();
    const onDismiss = vi.fn();
    const fetchMock = mockFetch({
      data: { migrated: true, alreadyMigrated: false, conversations: 1, messages: 2 },
    });

    renderWithProviders(
      <MigrationPrompt pending={{ conversations: 1, messages: 2 }} onDismiss={onDismiss} />,
    );

    await user.click(screen.getByRole('button', { name: /save to my account/i }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain('/api/guest/migrate');
    expect(init!.method).toBe('POST');
    // Consent travels with the request; the server refuses without it.
    expect(JSON.parse(init!.body as string)).toEqual({ confirm: true });

    // Reports that the data moved, so the caller knows the conversation URL is
    // now valid for this account.
    await waitFor(() => expect(onDismiss).toHaveBeenCalledWith(true));
  });

  it('discards without calling the server', async () => {
    const user = userEvent.setup();
    const onDismiss = vi.fn();
    const fetchMock = mockFetch({ data: {} });

    renderWithProviders(
      <MigrationPrompt pending={{ conversations: 1, messages: 2 }} onDismiss={onDismiss} />,
    );

    await user.click(screen.getByRole('button', { name: /discard/i }));

    expect(onDismiss).toHaveBeenCalledWith(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('recovers from a failed migration instead of trapping the user', async () => {
    const user = userEvent.setup();
    const onDismiss = vi.fn();
    mockFetch({ error: { code: 'INTERNAL_ERROR', message: 'Something went wrong.' } }, 500);

    renderWithProviders(
      <MigrationPrompt pending={{ conversations: 1, messages: 2 }} onDismiss={onDismiss} />,
    );

    await user.click(screen.getByRole('button', { name: /save to my account/i }));

    // The dialog closes and the user carries on; the conversation is untouched
    // server-side and can still be claimed later — so `migrated` is false.
    await waitFor(() => expect(onDismiss).toHaveBeenCalledWith(false));
  });
});

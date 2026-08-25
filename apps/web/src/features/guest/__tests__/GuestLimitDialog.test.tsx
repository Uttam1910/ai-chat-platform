import { describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { GuestLimitDialog } from '../GuestLimitDialog';
import { renderWithProviders } from '@/test/utils';

const navigate = vi.fn();
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return { ...actual, useNavigate: () => navigate };
});

/**
 * The conversion dialog.
 *
 * Its job is to be a clear, honest offer at the moment the limit is hit — not
 * a trap. So: it names what an account adds, it promises the conversation
 * survives, and it can be dismissed.
 */

describe('GuestLimitDialog', () => {
  it('explains the limit and what an account adds', () => {
    renderWithProviders(<GuestLimitDialog open onOpenChange={vi.fn()} used={10} />);

    expect(screen.getByRole('heading', { name: /used your free messages/i })).toBeInTheDocument();
    expect(screen.getByText(/10 messages on us/i)).toBeInTheDocument();
    // The reassurance that matters most at this moment.
    expect(screen.getByText(/this conversation moves to your account/i)).toBeInTheDocument();
    expect(screen.getByText(/keep chatting without limits/i)).toBeInTheDocument();
  });

  it('offers both creating an account and signing in', async () => {
    const user = userEvent.setup();
    renderWithProviders(<GuestLimitDialog open onOpenChange={vi.fn()} used={5} />);

    // The current location travels with them: migration keeps the
    // conversation's id, so they are returned to it after signing up.
    await user.click(screen.getByRole('button', { name: /create free account/i }));
    expect(navigate).toHaveBeenCalledWith('/register', {
      state: { from: expect.any(String) },
    });

    await user.click(screen.getByRole('button', { name: /^sign in$/i }));
    expect(navigate).toHaveBeenCalledWith('/login', { state: { from: expect.any(String) } });
  });

  it('can be dismissed — the transcript behind it is still worth reading', async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    renderWithProviders(<GuestLimitDialog open onOpenChange={onOpenChange} used={5} />);

    await user.click(screen.getByRole('button', { name: /not now/i }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('closes on Escape', async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    renderWithProviders(<GuestLimitDialog open onOpenChange={onOpenChange} used={5} />);

    await user.keyboard('{Escape}');
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('renders nothing when closed', () => {
    renderWithProviders(<GuestLimitDialog open={false} onOpenChange={vi.fn()} used={5} />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('handles the singular, and a visitor who sent nothing', () => {
    const { rerender } = renderWithProviders(
      <GuestLimitDialog open onOpenChange={vi.fn()} used={1} />,
    );
    expect(screen.getByText(/1 message on us/i)).toBeInTheDocument();

    rerender(<GuestLimitDialog open onOpenChange={vi.fn()} used={0} />);
    expect(screen.queryByText(/on us/i)).not.toBeInTheDocument();
    expect(screen.getByText(/create a free account to carry on/i)).toBeInTheDocument();
  });
});

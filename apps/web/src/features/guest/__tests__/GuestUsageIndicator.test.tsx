import { describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { GuestUsageIndicator } from '../GuestUsageIndicator';
import { makeGuestStatus, renderWithProviders } from '@/test/utils';

/**
 * The usage indicator.
 *
 * What matters is that it tells the truth quietly: correct wording and
 * pluralisation, escalating only when the allowance is genuinely nearly gone,
 * and never becoming the loudest thing on the page.
 */

describe('GuestUsageIndicator', () => {
  it('states how many free messages are left', () => {
    renderWithProviders(
      <GuestUsageIndicator status={makeGuestStatus({ remaining: 7 })} onCreateAccount={vi.fn()} />,
    );
    expect(screen.getByText(/7 free messages remaining/i)).toBeInTheDocument();
  });

  it('uses the singular for the last message', () => {
    renderWithProviders(
      <GuestUsageIndicator status={makeGuestStatus({ remaining: 1 })} onCreateAccount={vi.fn()} />,
    );
    expect(screen.getByText(/1 free message remaining/i)).toBeInTheDocument();
    expect(screen.queryByText(/messages remaining/i)).not.toBeInTheDocument();
  });

  it('stays muted while there is plenty left, and warns near the end', () => {
    const { rerender, container } = renderWithProviders(
      <GuestUsageIndicator
        status={makeGuestStatus({ limit: 10, remaining: 7 })}
        onCreateAccount={vi.fn()}
      />,
    );
    expect(container.querySelector('.text-quaternary')).not.toBeNull();
    expect(container.querySelector('.text-warning')).toBeNull();

    rerender(
      <GuestUsageIndicator
        status={makeGuestStatus({ limit: 10, remaining: 2 })}
        onCreateAccount={vi.fn()}
      />,
    );
    expect(container.querySelector('.text-warning')).not.toBeNull();
  });

  it('announces the exhausted state and offers the way out', async () => {
    const user = userEvent.setup();
    const onCreateAccount = vi.fn();

    renderWithProviders(
      <GuestUsageIndicator
        status={makeGuestStatus({ remaining: 0, used: 10, exhausted: true })}
        onCreateAccount={onCreateAccount}
      />,
    );

    expect(screen.getByRole('status')).toHaveTextContent(/reached the guest limit/i);

    await user.click(screen.getByRole('button', { name: /create a free account/i }));
    expect(onCreateAccount).toHaveBeenCalled();
  });

  it('renders nothing when guest mode is switched off', () => {
    const { container } = renderWithProviders(
      <GuestUsageIndicator status={makeGuestStatus({ enabled: false })} onCreateAccount={vi.fn()} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('is announced politely rather than as an alert', () => {
    renderWithProviders(
      <GuestUsageIndicator status={makeGuestStatus()} onCreateAccount={vi.fn()} />,
    );
    // A running counter must not interrupt a screen reader mid-sentence.
    expect(screen.getByRole('status')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

import { describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Composer } from '../Composer';
import { makeAttachment, renderWithProviders, testModel } from '@/test/utils';

/**
 * Composer behaviour.
 *
 * These assert what the control actually *does* — sends, does not send, swaps
 * to Stop, refuses empty input — rather than that it appears on screen.
 */

function setup(overrides: Partial<React.ComponentProps<typeof Composer>> = {}) {
  const onSend = vi.fn();
  const onStop = vi.fn();
  const onAttach = vi.fn();
  const onRemoveAttachment = vi.fn();
  const onSelectModel = vi.fn();

  const utils = renderWithProviders(
    <Composer
      onSend={onSend}
      onStop={onStop}
      isStreaming={false}
      sendOnEnter
      models={[testModel]}
      selectedModelId={testModel.id}
      onSelectModel={onSelectModel}
      attachments={[]}
      pendingUploads={[]}
      onAttach={onAttach}
      onRemoveAttachment={onRemoveAttachment}
      accept=".txt,.md"
      {...overrides}
    />,
  );

  return { ...utils, onSend, onStop, onAttach, onRemoveAttachment, onSelectModel };
}

describe('Composer', () => {
  it('sends on Enter when sendOnEnter is on', async () => {
    const user = userEvent.setup();
    const { onSend } = setup();

    await user.type(screen.getByLabelText('Message'), 'How do indexes work?');
    await user.keyboard('{Enter}');

    expect(onSend).toHaveBeenCalledWith('How do indexes work?');
  });

  it('inserts a newline on Shift+Enter instead of sending', async () => {
    const user = userEvent.setup();
    const { onSend } = setup();
    const input = screen.getByLabelText('Message') as HTMLTextAreaElement;

    await user.type(input, 'line one');
    await user.keyboard('{Shift>}{Enter}{/Shift}');
    await user.type(input, 'line two');

    expect(onSend).not.toHaveBeenCalled();
    expect(input.value).toBe('line one\nline two');
  });

  it('does not send on plain Enter when sendOnEnter is off', async () => {
    const user = userEvent.setup();
    const { onSend } = setup({ sendOnEnter: false });

    await user.type(screen.getByLabelText('Message'), 'a draft');
    await user.keyboard('{Enter}');
    expect(onSend).not.toHaveBeenCalled();

    // …but the explicit modifier still works.
    await user.keyboard('{Meta>}{Enter}{/Meta}');
    expect(onSend).toHaveBeenCalledWith('a draft');
  });

  it('refuses to send whitespace only', async () => {
    const user = userEvent.setup();
    const { onSend } = setup();

    await user.type(screen.getByLabelText('Message'), '    ');
    await user.keyboard('{Enter}');

    expect(onSend).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /send message/i })).toBeDisabled();
  });

  it('trims the message before sending', async () => {
    const user = userEvent.setup();
    const { onSend } = setup();

    await user.type(screen.getByLabelText('Message'), '  padded question  ');
    await user.keyboard('{Enter}');

    expect(onSend).toHaveBeenCalledWith('padded question');
  });

  it('clears the input after a successful send', async () => {
    const user = userEvent.setup();
    setup();
    const input = screen.getByLabelText('Message') as HTMLTextAreaElement;

    await user.type(input, 'something');
    await user.keyboard('{Enter}');

    await waitFor(() => expect(input.value).toBe(''));
  });

  it('shows Stop instead of Send while streaming, and stops on click', async () => {
    const user = userEvent.setup();
    const { onStop } = setup({ isStreaming: true });

    expect(screen.queryByRole('button', { name: /send message/i })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /stop generating/i }));
    expect(onStop).toHaveBeenCalled();
  });

  it('does not send while streaming', async () => {
    const user = userEvent.setup();
    const { onSend } = setup({ isStreaming: true });

    await user.type(screen.getByLabelText('Message'), 'queued message');
    await user.keyboard('{Enter}');

    expect(onSend).not.toHaveBeenCalled();
  });

  it('explains why it is disabled instead of just going grey', () => {
    setup({ disabled: true, disabledReason: 'No model available — add a provider API key' });

    const input = screen.getByLabelText('Message');
    expect(input).toBeDisabled();
    expect(input).toHaveAttribute('placeholder', expect.stringContaining('No model available'));
  });

  it('allows sending with only an attachment and no text', async () => {
    const user = userEvent.setup();
    const { onSend } = setup({ attachments: [makeAttachment()] });

    await user.click(screen.getByRole('button', { name: /send message/i }));
    expect(onSend).toHaveBeenCalledWith('');
  });

  it('lists attachments and removes them on request', async () => {
    const user = userEvent.setup();
    const attachment = makeAttachment({ filename: 'notes.md' });
    const { onRemoveAttachment } = setup({ attachments: [attachment] });

    expect(screen.getByText('notes.md')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /remove notes\.md/i }));

    expect(onRemoveAttachment).toHaveBeenCalledWith(attachment.id);
  });

  it('shows an uploading placeholder while a file is in flight', () => {
    setup({ pendingUploads: [{ id: 'p1', filename: 'big.pdf', sizeBytes: 900_000 }] });
    expect(screen.getByText('big.pdf')).toBeInTheDocument();
    expect(screen.getByText('Uploading…')).toBeInTheDocument();
  });

  it('attaches files dropped onto it', async () => {
    const { onAttach, container } = setup();
    const file = new File(['content'], 'dropped.txt', { type: 'text/plain' });

    const dropZone = container.firstElementChild as HTMLElement;
    const dataTransfer = {
      files: [file],
      types: ['Files'],
      items: [{ kind: 'file', type: 'text/plain' }],
    };

    const { fireEvent } = await import('@testing-library/react');
    fireEvent.dragEnter(dropZone, { dataTransfer });
    expect(screen.getByText('Drop files to attach')).toBeInTheDocument();

    fireEvent.drop(dropZone, { dataTransfer });
    expect(onAttach).toHaveBeenCalledWith([file]);
  });

  it('attaches a pasted file', async () => {
    const { onAttach } = setup();
    const file = new File(['content'], 'pasted.png', { type: 'image/png' });

    const { fireEvent } = await import('@testing-library/react');
    fireEvent.paste(screen.getByLabelText('Message'), {
      clipboardData: { files: [file], getData: () => '' },
    });

    expect(onAttach).toHaveBeenCalledWith([file]);
  });

  describe('in guest mode', () => {
    it('hides the attachment button and the model picker', () => {
      setup({ isGuest: true });

      // Neither is available to a guest, and an affordance that always fails is
      // worse than no affordance.
      expect(screen.queryByRole('button', { name: /attach files/i })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /current model/i })).not.toBeInTheDocument();

      // Sending still works — that is the whole point.
      expect(screen.getByLabelText('Message')).toBeEnabled();
    });

    it('does not offer a drop zone', async () => {
      const { onAttach, container } = setup({ isGuest: true });
      const { fireEvent } = await import('@testing-library/react');

      const dropZone = container.firstElementChild as HTMLElement;
      const dataTransfer = { files: [new File(['x'], 'a.txt')], types: ['Files'] };

      fireEvent.dragEnter(dropZone, { dataTransfer });
      expect(screen.queryByText('Drop files to attach')).not.toBeInTheDocument();

      fireEvent.drop(dropZone, { dataTransfer });
      expect(onAttach).not.toHaveBeenCalled();
    });

    it('renders the usage footer beneath the composer', () => {
      setup({ isGuest: true, footer: <p>7 free messages remaining</p> });
      expect(screen.getByText('7 free messages remaining')).toBeInTheDocument();
      // The standard hint is still there; the footer sits with it, not over it.
      expect(screen.getByText(/Enter to send/)).toBeInTheDocument();
    });

    it('still sends normally', async () => {
      const user = userEvent.setup();
      const { onSend } = setup({ isGuest: true });

      await user.type(screen.getByLabelText('Message'), 'guest question');
      await user.keyboard('{Enter}');

      expect(onSend).toHaveBeenCalledWith('guest question');
    });
  });

  it('describes the send shortcut for the current setting', () => {
    const { rerender } = setup({ sendOnEnter: true });
    expect(screen.getByText(/Enter to send/)).toBeInTheDocument();

    rerender(
      <Composer
        onSend={vi.fn()}
        onStop={vi.fn()}
        isStreaming={false}
        sendOnEnter={false}
        models={[testModel]}
        selectedModelId={testModel.id}
        onSelectModel={vi.fn()}
        attachments={[]}
        pendingUploads={[]}
        onAttach={vi.fn()}
        onRemoveAttachment={vi.fn()}
        accept=""
      />,
    );
    expect(screen.getByText(/Ctrl\+Enter to send/)).toBeInTheDocument();
  });
});

import { describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MessageItem } from '../MessageItem';
import {
  makeAttachment,
  makeMessage,
  renderWithProviders,
  testModel,
  testUser,
  withText,
} from '@/test/utils';

/**
 * Message rendering and the actions attached to a turn.
 *
 * The markdown assertions matter for more than looks: they prove model output
 * is turned into a React tree, so a response containing HTML or a script tag is
 * rendered as text rather than executed.
 */

describe('assistant messages', () => {
  it('renders markdown structure rather than raw syntax', () => {
    const markdown = [
      '## Heading',
      '',
      'Some **bold** text with `inline code`.',
      '',
      '- first item',
      '- second item',
      '',
      '| Column | Value |',
      '| --- | --- |',
      '| a | 1 |',
      '',
      '```sql',
      'SELECT 1;',
      '```',
      '',
      '> A quotation.',
    ].join('\n');

    renderWithProviders(
      <MessageItem message={withText(makeMessage(), markdown)} user={testUser} model={testModel} />,
    );

    expect(screen.getByRole('heading', { level: 2, name: 'Heading' })).toBeInTheDocument();
    expect(screen.getByText('bold').tagName).toBe('STRONG');
    expect(screen.getByText('inline code').tagName).toBe('CODE');
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(screen.getByRole('table')).toBeInTheDocument();
    // Syntax highlighting splits the code across spans, so assert on the
    // block's text content rather than on a single text node.
    const codeBlock = document.querySelector('pre code');
    expect(codeBlock?.textContent).toContain('SELECT 1;');
    expect(screen.getByText('sql')).toBeInTheDocument();
    expect(screen.getByText('A quotation.')).toBeInTheDocument();
    // The literal markdown must not survive to the DOM.
    expect(screen.queryByText(/## Heading/)).not.toBeInTheDocument();
  });

  it('renders HTML in model output as text, never as markup', () => {
    const hostile = 'Consider <img src=x onerror="alert(1)"> and <script>alert(2)</script>.';

    const { container } = renderWithProviders(
      <MessageItem message={withText(makeMessage(), hostile)} user={testUser} />,
    );

    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByText(/onerror/)).toBeInTheDocument();
  });

  it('labels a code block with its language and offers a copy button', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(navigator.clipboard, 'writeText').mockImplementation(writeText);

    renderWithProviders(
      <MessageItem
        message={withText(makeMessage(), '```python\nprint("hi")\n```')}
        user={testUser}
      />,
    );

    expect(screen.getByText('python')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /python code block/i }));
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining('print("hi")'));
    expect(await screen.findByText('Copied')).toBeInTheDocument();
  });

  it('copies the whole response', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(navigator.clipboard, 'writeText').mockImplementation(writeText);

    renderWithProviders(
      <MessageItem message={withText(makeMessage(), 'The full answer.')} user={testUser} />,
    );

    await user.click(screen.getByRole('button', { name: /^copy$/i }));
    expect(writeText).toHaveBeenCalledWith('The full answer.');
  });

  it('shows live text and a caret while streaming, and hides the action row', () => {
    renderWithProviders(
      <MessageItem
        message={makeMessage({ status: 'STREAMING', parts: [] })}
        user={testUser}
        streamingText="Partial ans"
        isStreaming
      />,
    );

    expect(screen.getByText(/Partial ans/)).toBeInTheDocument();
    // Actions would be meaningless mid-answer.
    expect(screen.queryByRole('button', { name: /regenerate/i })).not.toBeInTheDocument();
  });

  it('shows a waiting indicator before the first token arrives', () => {
    renderWithProviders(
      <MessageItem
        message={makeMessage({ status: 'STREAMING', parts: [] })}
        user={testUser}
        streamingText=""
        isStreaming
      />,
    );

    expect(screen.getByRole('status', { name: /generating response/i })).toBeInTheDocument();
  });

  it('surfaces a failure with a retry, and keeps any partial answer', async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn();

    renderWithProviders(
      <MessageItem
        message={withText(
          makeMessage({
            status: 'ERROR',
            error: { code: 'PROVIDER_ERROR', message: 'Claude is temporarily unavailable.' },
          }),
          'This much was written',
        )}
        user={testUser}
        onRetry={onRetry}
      />,
    );

    const alert = screen.getByRole('alert');
    expect(within(alert).getByText('Claude is temporarily unavailable.')).toBeInTheDocument();
    expect(screen.getByText('This much was written')).toBeInTheDocument();
    expect(within(alert).getByText(/partial answer above has been kept/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /retry/i }));
    expect(onRetry).toHaveBeenCalled();
  });

  it('says plainly when the user stopped a response', () => {
    renderWithProviders(
      <MessageItem
        message={withText(makeMessage({ status: 'CANCELLED', finishReason: 'cancelled' }), 'Half of it')}
        user={testUser}
      />,
    );
    expect(screen.getByText(/you stopped this response/i)).toBeInTheDocument();
  });

  it('offers Continue only when the answer was cut off', () => {
    const onContinue = vi.fn();

    const { rerender } = renderWithProviders(
      <MessageItem
        message={withText(makeMessage({ finishReason: 'stop' }), 'Complete answer')}
        user={testUser}
        onContinue={onContinue}
      />,
    );
    expect(screen.queryByRole('button', { name: /continue/i })).not.toBeInTheDocument();

    rerender(
      <MessageItem
        message={withText(makeMessage({ finishReason: 'length' }), 'Truncated answer')}
        user={testUser}
        onContinue={onContinue}
      />,
    );
    expect(screen.getByRole('button', { name: /continue/i })).toBeInTheDocument();
    expect(screen.getByText(/hit the length limit/i)).toBeInTheDocument();
  });

  it('shows token usage only when the setting is on', () => {
    const message = withText(makeMessage(), 'Answer');

    const { rerender } = renderWithProviders(
      <MessageItem message={message} user={testUser} showUsage />,
    );
    expect(screen.getByText(/10 in · 40 out/)).toBeInTheDocument();

    rerender(<MessageItem message={message} user={testUser} showUsage={false} />);
    expect(screen.queryByText(/10 in · 40 out/)).not.toBeInTheDocument();
  });

  it('collapses a reasoning trace behind a disclosure', async () => {
    const user = userEvent.setup();
    const message = makeMessage({
      parts: [
        { id: 'r', type: 'REASONING', position: 0, text: 'Considering the index options.', metadata: null, attachment: null },
        { id: 't', type: 'TEXT', position: 1, text: 'Use a partial index.', metadata: null, attachment: null },
      ],
    });

    renderWithProviders(<MessageItem message={message} user={testUser} />);

    const toggle = screen.getByRole('button', { name: /thought process/i });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('Considering the index options.')).not.toBeInTheDocument();

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Considering the index options.')).toBeInTheDocument();
  });
});

describe('user messages', () => {
  it('renders the text and its attachments', () => {
    renderWithProviders(
      <MessageItem
        message={{
          ...withText(makeMessage({ role: 'USER' }), 'What does this file say?'),
          attachments: [makeAttachment({ filename: 'report.pdf', kind: 'DOCUMENT' })],
        }}
        user={testUser}
      />,
    );

    expect(screen.getByText('What does this file say?')).toBeInTheDocument();
    expect(screen.getByText('report.pdf')).toBeInTheDocument();
  });

  it('edits and resends, warning that later replies are discarded', async () => {
    const user = userEvent.setup();
    const onEdit = vi.fn();

    renderWithProviders(
      <MessageItem
        message={withText(makeMessage({ role: 'USER' }), 'Original question')}
        user={testUser}
        onEdit={onEdit}
      />,
    );

    await user.click(screen.getByRole('button', { name: /edit message/i }));

    const textarea = screen.getByLabelText(/edit your message/i);
    expect(textarea).toHaveValue('Original question');
    expect(screen.getByText(/removes the replies that came after/i)).toBeInTheDocument();

    await user.clear(textarea);
    await user.type(textarea, 'Revised question');
    await user.click(screen.getByRole('button', { name: /save & resend/i }));

    expect(onEdit).toHaveBeenCalledWith('Revised question');
  });

  it('abandons an edit on Escape without calling back', async () => {
    const user = userEvent.setup();
    const onEdit = vi.fn();

    renderWithProviders(
      <MessageItem
        message={withText(makeMessage({ role: 'USER' }), 'Original question')}
        user={testUser}
        onEdit={onEdit}
      />,
    );

    await user.click(screen.getByRole('button', { name: /edit message/i }));
    await user.type(screen.getByLabelText(/edit your message/i), ' changed');
    await user.keyboard('{Escape}');

    expect(onEdit).not.toHaveBeenCalled();
    expect(screen.getByText('Original question')).toBeInTheDocument();
  });

  it('will not save an edit that changes nothing', async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <MessageItem
        message={withText(makeMessage({ role: 'USER' }), 'Unchanged')}
        user={testUser}
        onEdit={vi.fn()}
      />,
    );

    await user.click(screen.getByRole('button', { name: /edit message/i }));
    expect(screen.getByRole('button', { name: /save & resend/i })).toBeDisabled();
  });

  it('marks a message that was edited', () => {
    renderWithProviders(
      <MessageItem
        message={withText(makeMessage({ role: 'USER', editedAt: new Date().toISOString() }), 'Edited text')}
        user={testUser}
      />,
    );
    expect(screen.getByText('edited')).toBeInTheDocument();
  });
});

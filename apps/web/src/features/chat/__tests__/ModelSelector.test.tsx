import { describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ModelSelector } from '../ModelSelector';
import { renderWithProviders, testModel, unavailableModel } from '@/test/utils';

/**
 * The model picker.
 *
 * The behaviour worth protecting: an unavailable model is *shown with a reason*
 * and cannot be selected. Hiding it would be confusing; enabling it would send
 * a request the server is going to refuse.
 */

describe('ModelSelector', () => {
  it('names the current model in its accessible label', () => {
    renderWithProviders(
      <ModelSelector models={[testModel]} selectedId={testModel.id} onSelect={vi.fn()} />,
    );
    expect(screen.getByRole('button', { name: /current model: Local echo/i })).toBeInTheDocument();
  });

  it('groups models by provider', async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <ModelSelector models={[testModel, unavailableModel]} selectedId={testModel.id} onSelect={vi.fn()} />,
    );

    await user.click(screen.getByRole('button'));
    expect(await screen.findByText('Local')).toBeInTheDocument();
    expect(screen.getByText('Anthropic')).toBeInTheDocument();
  });

  it('selects an available model', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    const second = { ...testModel, id: 'other-model', displayName: 'Other model' };

    renderWithProviders(
      <ModelSelector models={[testModel, second]} selectedId={testModel.id} onSelect={onSelect} />,
    );

    await user.click(screen.getByRole('button'));
    await user.click(await screen.findByRole('menuitem', { name: /Other model/i }));

    expect(onSelect).toHaveBeenCalledWith('other-model');
  });

  it('disables an unavailable model and explains why', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();

    renderWithProviders(
      <ModelSelector models={[testModel, unavailableModel]} selectedId={testModel.id} onSelect={onSelect} />,
    );

    await user.click(screen.getByRole('button'));

    const item = await screen.findByRole('menuitem', { name: /Claude Opus 5/i });
    expect(item).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText('No API key is configured for this provider.')).toBeInTheDocument();

    await user.click(item);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('marks vision support so the user knows images will work', async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <ModelSelector
        models={[{ ...testModel, supportsVision: true }]}
        selectedId={testModel.id}
        onSelect={vi.fn()}
      />,
    );

    await user.click(screen.getByRole('button'));
    expect(await screen.findByLabelText('Supports images')).toBeInTheDocument();
  });

  it('is locked while a response is streaming', () => {
    renderWithProviders(
      <ModelSelector models={[testModel]} selectedId={testModel.id} onSelect={vi.fn()} disabled />,
    );
    expect(screen.getByRole('button')).toBeDisabled();
  });
});

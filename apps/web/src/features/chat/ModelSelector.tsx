import { Check, ChevronDown, Eye, Sparkles, Zap, Gauge, Lock } from 'lucide-react';
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger } from '@/components/ui/Menu';
import { cn } from '@/lib/utils';
import type { Model, ModelTier } from '@/types/api';

/**
 * Model picker.
 *
 * The list is whatever the server sent — including models it has disabled,
 * shown greyed out with the reason. Hiding them would leave a user wondering
 * why the model they expected is missing; explaining is cheaper than support.
 *
 * Whatever is chosen here is re-validated on the server for every message.
 */

const TIER_ICON: Record<ModelTier, React.ComponentType<{ className?: string }>> = {
  FAST: Zap,
  BALANCED: Gauge,
  ADVANCED: Sparkles,
};

const TIER_LABEL: Record<ModelTier, string> = {
  FAST: 'Fast',
  BALANCED: 'Balanced',
  ADVANCED: 'Advanced',
};

interface ModelSelectorProps {
  models: Model[];
  selectedId: string | null;
  onSelect: (modelId: string) => void;
  disabled?: boolean;
  compact?: boolean;
}

export function ModelSelector({ models, selectedId, onSelect, disabled, compact }: ModelSelectorProps) {
  const selected = models.find((model) => model.id === selectedId) ?? models.find((m) => m.available);
  const grouped = new Map<string, Model[]>();
  for (const model of models) {
    const list = grouped.get(model.providerDisplayName) ?? [];
    list.push(model);
    grouped.set(model.providerDisplayName, list);
  }

  const Icon = selected ? TIER_ICON[selected.tier] : Gauge;

  return (
    <Menu>
      <MenuTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          className={cn(
            'inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-[12.5px] font-medium',
            'text-secondary transition-colors hover:bg-surface-hover hover:text-primary',
            'disabled:pointer-events-none disabled:opacity-50',
          )}
        >
          <Icon className="size-3.5 shrink-0" aria-hidden />
          <span className={cn('truncate', compact && 'max-w-[7rem]')}>
            {selected?.displayName ?? 'Select a model'}
          </span>
          <ChevronDown className="size-3 shrink-0 opacity-60" aria-hidden />
          <span className="sr-only">
            {selected ? `Current model: ${selected.displayName}. Change model.` : 'Select a model'}
          </span>
        </button>
      </MenuTrigger>

      <MenuContent align="start" className="w-[19rem]">
        {[...grouped.entries()].map(([provider, providerModels], index) => (
          <div key={provider}>
            {index > 0 ? <MenuSeparator /> : null}
            <MenuLabel>{provider}</MenuLabel>
            {providerModels.map((model) => {
              const TierIcon = TIER_ICON[model.tier];
              const isSelected = model.id === selectedId;

              return (
                <MenuItem
                  key={model.id}
                  disabled={!model.available}
                  onSelect={() => model.available && onSelect(model.id)}
                  className="items-start gap-3 py-2"
                >
                  <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-md bg-surface-hover">
                    {model.available ? (
                      <TierIcon className="size-3.5 text-tertiary" aria-hidden />
                    ) : (
                      <Lock className="size-3 text-quaternary" aria-hidden />
                    )}
                  </span>

                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5">
                      <span className="truncate font-medium text-primary">{model.displayName}</span>
                      <span className="rounded bg-surface-hover px-1 py-px text-[10px] font-medium uppercase tracking-wide text-quaternary">
                        {TIER_LABEL[model.tier]}
                      </span>
                      {model.supportsVision ? (
                        <Eye className="size-3 shrink-0 text-quaternary" aria-label="Supports images" />
                      ) : null}
                    </span>
                    <span className="mt-0.5 block text-[11.5px] leading-snug text-tertiary">
                      {model.available ? model.description : model.unavailableReason}
                    </span>
                  </span>

                  {isSelected ? <Check className="mt-1 size-3.5 shrink-0 text-accent" aria-hidden /> : null}
                </MenuItem>
              );
            })}
          </div>
        ))}
      </MenuContent>
    </Menu>
  );
}

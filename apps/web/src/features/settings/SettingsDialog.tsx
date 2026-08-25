import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import * as SwitchPrimitive from '@radix-ui/react-switch';
import { Monitor, Moon, Sun } from 'lucide-react';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/Dialog';
import { Button } from '@/components/ui/Button';
import { TextArea, TextInput } from '@/components/ui/Field';
import { Spinner } from '@/components/ui/Feedback';
import { toast } from '@/components/ui/toast-store';
import { cn, formatCost, formatNumber } from '@/lib/utils';
import { errorMessage, ApiError } from '@/lib/api';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query';
import { useUiStore } from '@/stores/ui';
import { useThemeStore } from '@/stores/theme';
import { authApi } from '@/features/auth/auth.api';
import type { ThemePreference, UsageSummary, User } from '@/types/api';
import { useModels, useSettings, useUpdateSettings } from './useSettings';

type Tab = 'general' | 'model' | 'account' | 'usage';

const TABS: { id: Tab; label: string }[] = [
  { id: 'general', label: 'General' },
  { id: 'model', label: 'Model' },
  { id: 'account', label: 'Account' },
  { id: 'usage', label: 'Usage' },
];

function Row({
  label,
  description,
  children,
}: {
  label: string;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-start justify-between gap-6 py-3.5">
      <div className="min-w-0">
        <p className="text-[13px] font-medium text-primary">{label}</p>
        {description ? (
          <p className="mt-0.5 text-[12px] leading-relaxed text-tertiary">{description}</p>
        ) : null}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

function Toggle({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  label: string;
}) {
  return (
    <SwitchPrimitive.Root
      checked={checked}
      onCheckedChange={onChange}
      aria-label={label}
      className={cn(
        'relative h-5 w-9 rounded-full transition-colors',
        checked ? 'bg-accent' : 'bg-surface-active',
      )}
    >
      <SwitchPrimitive.Thumb
        className={cn(
          'block size-4 rounded-full bg-white shadow-subtle transition-transform',
          'translate-x-0.5 data-[state=checked]:translate-x-[1.125rem]',
        )}
      />
    </SwitchPrimitive.Root>
  );
}

const THEMES: { value: ThemePreference; label: string; icon: typeof Sun }[] = [
  { value: 'LIGHT', label: 'Light', icon: Sun },
  { value: 'DARK', label: 'Dark', icon: Moon },
  { value: 'SYSTEM', label: 'System', icon: Monitor },
];

function GeneralTab() {
  const { data: settings } = useSettings();
  const update = useUpdateSettings();
  const preference = useThemeStore((state) => state.preference);
  const setPreference = useThemeStore((state) => state.setPreference);

  if (!settings) return <Spinner />;

  return (
    <div className="divide-y divide-line">
      <Row label="Appearance" description="System follows your operating system setting.">
        <div className="flex gap-1 rounded-lg bg-surface-hover p-0.5" role="group" aria-label="Theme">
          {THEMES.map(({ value, label, icon: Icon }) => (
            <button
              key={value}
              type="button"
              aria-pressed={preference === value}
              onClick={() => {
                setPreference(value);
                update.mutate({ theme: value });
              }}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[12px] font-medium transition-colors',
                preference === value
                  ? 'bg-surface text-primary shadow-subtle'
                  : 'text-tertiary hover:text-secondary',
              )}
            >
              <Icon className="size-3.5" aria-hidden />
              {label}
            </button>
          ))}
        </div>
      </Row>

      <Row
        label="Send with Enter"
        description="When off, Enter adds a newline and ⌘/Ctrl+Enter sends."
      >
        <Toggle
          checked={settings.sendOnEnter}
          onChange={(value) => update.mutate({ sendOnEnter: value })}
          label="Send with Enter"
        />
      </Row>

      <Row label="Show token usage" description="Displays token counts beneath each response.">
        <Toggle
          checked={settings.showTokenUsage}
          onChange={(value) => update.mutate({ showTokenUsage: value })}
          label="Show token usage"
        />
      </Row>
    </div>
  );
}

function ModelTab() {
  const { data: settings } = useSettings();
  const { data: models = [] } = useModels();
  const update = useUpdateSettings();
  const [prompt, setPrompt] = useState('');
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    if (settings && !dirty) setPrompt(settings.systemPrompt ?? '');
  }, [settings, dirty]);

  if (!settings) return <Spinner />;

  const available = models.filter((model) => model.available);

  return (
    <div className="space-y-5 py-1">
      <div>
        <label htmlFor="default-model" className="mb-1.5 block text-[13px] font-medium text-secondary">
          Default model
        </label>
        <select
          id="default-model"
          value={settings.defaultModelId ?? ''}
          onChange={(event) => update.mutate({ defaultModelId: event.target.value || null })}
          className={cn(
            'h-10 w-full rounded-lg border border-line bg-surface px-3 text-sm text-primary',
            'transition-colors hover:border-line-strong focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/25',
          )}
        >
          <option value="">Let Atlas choose</option>
          {available.map((model) => (
            <option key={model.id} value={model.id}>
              {model.displayName} — {model.providerDisplayName}
            </option>
          ))}
        </select>
        {available.length === 0 ? (
          <p className="mt-1.5 text-[12px] text-warning">
            No models are available. Add a provider API key to the server configuration.
          </p>
        ) : null}
      </div>

      <div>
        <TextArea
          label="Custom instructions"
          hint="Included with every conversation. Use it for tone, formatting or context about you."
          value={prompt}
          maxLength={8000}
          rows={6}
          onChange={(event) => {
            setPrompt(event.target.value);
            setDirty(true);
          }}
          placeholder="e.g. I'm a backend engineer. Prefer concise answers with runnable examples."
        />
        {dirty ? (
          <div className="mt-2 flex justify-end gap-2">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setPrompt(settings.systemPrompt ?? '');
                setDirty(false);
              }}
            >
              Cancel
            </Button>
            <Button
              size="sm"
              variant="primary"
              onClick={() => {
                update.mutate({ systemPrompt: prompt.trim() || null });
                setDirty(false);
                toast.success('Instructions saved');
              }}
            >
              Save
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function AccountTab({ user }: { user: User }) {
  const [name, setName] = useState(user.name);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [saving, setSaving] = useState(false);
  const [passwordError, setPasswordError] = useState<string | undefined>();

  return (
    <div className="space-y-6 py-1">
      <div className="space-y-3">
        <TextInput
          label="Display name"
          value={name}
          maxLength={80}
          onChange={(event) => setName(event.target.value)}
        />
        <TextInput label="Email" value={user.email} disabled readOnly />
        {name !== user.name ? (
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => setName(user.name)}>
              Cancel
            </Button>
            <Button
              size="sm"
              variant="primary"
              loading={saving}
              onClick={async () => {
                setSaving(true);
                try {
                  await authApi.updateProfile({ name: name.trim() });
                  toast.success('Profile updated');
                  window.location.reload();
                } catch (error) {
                  toast.error('Could not update profile', errorMessage(error));
                } finally {
                  setSaving(false);
                }
              }}
            >
              Save
            </Button>
          </div>
        ) : null}
      </div>

      <div className="border-t border-line pt-5">
        <h3 className="mb-3 text-[13px] font-medium text-primary">Change password</h3>
        <div className="space-y-3">
          <TextInput
            label="Current password"
            type="password"
            autoComplete="current-password"
            value={current}
            onChange={(event) => setCurrent(event.target.value)}
          />
          <TextInput
            label="New password"
            type="password"
            autoComplete="new-password"
            hint="At least 12 characters."
            error={passwordError}
            value={next}
            onChange={(event) => {
              setNext(event.target.value);
              setPasswordError(undefined);
            }}
          />
          <Button
            variant="secondary"
            size="sm"
            disabled={!current || next.length < 12}
            onClick={async () => {
              try {
                await authApi.changePassword(current, next);
                setCurrent('');
                setNext('');
                toast.success('Password changed', 'Other devices have been signed out.');
              } catch (error) {
                if (error instanceof ApiError) setPasswordError(error.message);
                else toast.error('Could not change password', errorMessage(error));
              }
            }}
          >
            Update password
          </Button>
        </div>
      </div>

      <div className="border-t border-line pt-5">
        <h3 className="mb-1 text-[13px] font-medium text-primary">Sessions</h3>
        <p className="mb-3 text-[12px] text-tertiary">
          Signs you out on every device, including this one.
        </p>
        <Button
          variant="secondary"
          size="sm"
          onClick={async () => {
            try {
              await authApi.revokeAllSessions();
              window.location.href = '/login';
            } catch (error) {
              toast.error('Could not sign out', errorMessage(error));
            }
          }}
        >
          Sign out everywhere
        </Button>
      </div>
    </div>
  );
}

function UsageTab() {
  const { data, isLoading } = useQuery({
    queryKey: queryKeys.usage(30),
    queryFn: () => api.get<UsageSummary>('/usage?days=30'),
  });

  if (isLoading) return <Spinner />;
  if (!data) return null;

  const { totals, byModel } = data;

  return (
    <div className="space-y-5 py-1">
      <div className="grid grid-cols-3 gap-3">
        {[
          { label: 'Requests', value: formatNumber(totals.requests) },
          { label: 'Tokens', value: formatNumber(totals.totalTokens) },
          { label: 'Est. cost', value: formatCost(totals.estimatedCostUsd) },
        ].map((stat) => (
          <div key={stat.label} className="rounded-lg bg-surface-hover px-3 py-2.5">
            <p className="text-[11px] uppercase tracking-wide text-quaternary">{stat.label}</p>
            <p className="mt-0.5 text-[17px] font-semibold tabular-nums text-primary">{stat.value}</p>
          </div>
        ))}
      </div>

      <p className="text-[11.5px] leading-relaxed text-tertiary">
        Last 30 days. Cost is estimated from published per-token prices and is not a bill.
        {totals.unreportedRequests > 0
          ? ` ${totals.unreportedRequests} request${totals.unreportedRequests === 1 ? '' : 's'} returned no usage data from the provider and are excluded from these totals.`
          : ''}
      </p>

      {byModel.length > 0 ? (
        <div className="overflow-hidden rounded-lg border border-line">
          <table className="w-full text-[12.5px]">
            <thead className="bg-surface-hover">
              <tr>
                <th className="px-3 py-2 text-left font-medium text-secondary">Model</th>
                <th className="px-3 py-2 text-right font-medium text-secondary">Requests</th>
                <th className="px-3 py-2 text-right font-medium text-secondary">Tokens</th>
              </tr>
            </thead>
            <tbody>
              {byModel.map((row) => (
                <tr key={row.modelId} className="border-t border-line">
                  <td className="px-3 py-2 text-primary">{row.displayName}</td>
                  <td className="px-3 py-2 text-right tabular-nums text-secondary">
                    {formatNumber(row.requests)}
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums text-secondary">
                    {formatNumber(row.inputTokens + row.outputTokens)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="text-[12.5px] text-tertiary">No usage recorded yet.</p>
      )}
    </div>
  );
}

export function SettingsDialog({ user }: { user: User }) {
  const open = useUiStore((state) => state.settingsOpen);
  const setOpen = useUiStore((state) => state.setSettingsOpen);
  const [tab, setTab] = useState<Tab>('general');

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Settings</DialogTitle>
          <DialogDescription>Preferences apply to your account across devices.</DialogDescription>
        </DialogHeader>

        <div className="px-6">
          <div role="tablist" aria-label="Settings sections" className="flex gap-1 border-b border-line">
            {TABS.map((item) => (
              <button
                key={item.id}
                role="tab"
                type="button"
                id={`settings-tab-${item.id}`}
                aria-selected={tab === item.id}
                aria-controls={`settings-panel-${item.id}`}
                onClick={() => setTab(item.id)}
                className={cn(
                  '-mb-px border-b-2 px-3 py-2 text-[13px] font-medium transition-colors',
                  tab === item.id
                    ? 'border-primary text-primary'
                    : 'border-transparent text-tertiary hover:text-secondary',
                )}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>

        <DialogBody className="pb-6">
          <div
            role="tabpanel"
            id={`settings-panel-${tab}`}
            aria-labelledby={`settings-tab-${tab}`}
            className="min-h-[16rem]"
          >
            {tab === 'general' ? <GeneralTab /> : null}
            {tab === 'model' ? <ModelTab /> : null}
            {tab === 'account' ? <AccountTab user={user} /> : null}
            {tab === 'usage' ? <UsageTab /> : null}
          </div>
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}

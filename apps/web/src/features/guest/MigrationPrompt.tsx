import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/Dialog';
import { Button } from '@/components/ui/Button';
import { errorMessage } from '@/lib/api';
import { toast } from '@/components/ui/toast-store';
import { useMigrateGuest } from './useGuest';
import type { PendingMigration } from '@/types/api';

/**
 * Offered after an *existing* account signs in while holding a guest session.
 *
 * Registration migrates automatically — the account did not exist a moment ago,
 * so the guest data cannot belong to anyone else. Signing in is different: the
 * machine may be shared or borrowed, and the conversation on screen may be
 * someone else's. So it is offered, not assumed.
 */

interface MigrationPromptProps {
  pending: PendingMigration | null;
  /** `migrated` is true only when the conversation now belongs to the account. */
  onDismiss: (migrated: boolean) => void;
}

export function MigrationPrompt({ pending, onDismiss }: MigrationPromptProps) {
  const migrate = useMigrateGuest();

  if (!pending) return null;

  const { conversations, messages } = pending;
  const label = conversations === 1 ? 'conversation' : 'conversations';

  return (
    <Dialog open onOpenChange={(open) => !open && onDismiss(false)}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Save this session to your account?</DialogTitle>
          <DialogDescription>
            You have {conversations} {label} from before you signed in
            {messages > 0 ? `, with ${messages} ${messages === 1 ? 'message' : 'messages'}` : ''}.
          </DialogDescription>
        </DialogHeader>

        <DialogBody>
          <p className="text-[13px] leading-relaxed text-secondary">
            Saving adds {conversations === 1 ? 'it' : 'them'} to your history. Nothing already in
            your account is changed. If this isn&apos;t your conversation — a shared computer, say —
            discard it.
          </p>
        </DialogBody>

        <DialogFooter>
          <Button variant="ghost" onClick={() => onDismiss(false)} disabled={migrate.isPending}>
            Discard
          </Button>
          <Button
            variant="primary"
            loading={migrate.isPending}
            onClick={() => {
              migrate.mutate(undefined, {
                onSuccess: (summary) => {
                  toast.success(
                    summary.migrated ? 'Conversation saved' : 'Already saved',
                    summary.migrated
                      ? `${summary.conversations} ${summary.conversations === 1 ? 'conversation is' : 'conversations are'} now in your account.`
                      : undefined,
                  );
                  onDismiss(summary.migrated || summary.alreadyMigrated);
                },
                onError: (error) => {
                  toast.error('Could not save the conversation', errorMessage(error));
                  onDismiss(false);
                },
              });
            }}
          >
            Save to my account
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

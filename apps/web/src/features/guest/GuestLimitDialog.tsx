import { useLocation, useNavigate } from 'react-router-dom';
import { Check } from 'lucide-react';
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

/**
 * The conversion moment.
 *
 * Shown once the server refuses a message with `GUEST_LIMIT_REACHED`. It is
 * framed around what an account *adds* rather than what the visitor has lost,
 * and it names the thing they most want to hear: the conversation they were in
 * the middle of comes with them. It is dismissible — a modal that cannot be
 * closed turns a nudge into a hostage situation, and the transcript behind it
 * is still worth reading.
 */

const BENEFITS = [
  'Keep chatting without limits',
  'This conversation moves to your account',
  'Full history, searchable and saved',
  'Attach PDFs, documents and images',
  'Pick between models',
  'Pick up on any device',
];

interface GuestLimitDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Messages the visitor sent before hitting the limit. */
  used: number;
}

export function GuestLimitDialog({ open, onOpenChange, used }: GuestLimitDialogProps) {
  const navigate = useNavigate();
  const location = useLocation();

  // Where to send them back to afterwards. Migration keeps the conversation's
  // id, so this exact URL still resolves once it belongs to their account —
  // which is what makes "this conversation comes with you" literally true
  // rather than "it is somewhere in your sidebar".
  const returnTo = { state: { from: location.pathname } };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>You&apos;ve used your free messages</DialogTitle>
          <DialogDescription>
            {used > 0
              ? `That's ${used} ${used === 1 ? 'message' : 'messages'} on us. Create a free account to carry on — this conversation comes with you.`
              : 'Create a free account to carry on — this conversation comes with you.'}
          </DialogDescription>
        </DialogHeader>

        <DialogBody>
          <ul className="space-y-2">
            {BENEFITS.map((benefit) => (
              <li key={benefit} className="flex items-start gap-2.5">
                <span
                  className="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full bg-accent-soft"
                  aria-hidden
                >
                  <Check className="size-2.5 text-accent" />
                </span>
                <span className="text-[13px] leading-relaxed text-secondary">{benefit}</span>
              </li>
            ))}
          </ul>
        </DialogBody>

        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Not now
          </Button>
          <Button variant="secondary" onClick={() => navigate('/login', returnTo)}>
            Sign in
          </Button>
          <Button variant="primary" onClick={() => navigate('/register', returnTo)}>
            Create free account
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

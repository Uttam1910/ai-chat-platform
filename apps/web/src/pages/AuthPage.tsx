import { useRef, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { Button } from '@/components/ui/Button';
import { TextInput } from '@/components/ui/Field';
import { toast } from '@/components/ui/toast-store';
import { ApiError, errorMessage } from '@/lib/api';
import { authApi } from '@/features/auth/auth.api';
import { useAuth, useLogin, useRegister } from '@/features/auth/useAuth';
import { useGuestStatus } from '@/features/guest/useGuest';
import { MigrationPrompt } from '@/features/guest/MigrationPrompt';
import type { PendingMigration } from '@/types/api';

/**
 * Sign in, sign up and password reset.
 *
 * One shell, three modes. Server-side field errors are mapped back onto the
 * inputs that produced them rather than being flattened into a toast, so the
 * user can see which field to fix.
 */

function AuthShell({
  title,
  subtitle,
  children,
  footer,
}: {
  title: string;
  subtitle: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
}) {
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center bg-canvas px-4 py-10">
      <div className="w-full max-w-[22rem]">
        <div className="mb-8 flex flex-col items-center text-center">
          <span
            className="mb-4 flex size-9 items-center justify-center rounded-xl bg-solid text-solid-text"
            aria-hidden
          >
            <span className="text-[14px] font-bold">A</span>
          </span>
          <h1 className="text-[20px] font-semibold tracking-tight text-primary">{title}</h1>
          <p className="mt-1.5 text-[13px] leading-relaxed text-tertiary">{subtitle}</p>
        </div>

        {children}

        {footer ? <div className="mt-6 text-center text-[13px] text-tertiary">{footer}</div> : null}
      </div>
    </div>
  );
}

export function LoginPage() {
  const { isAuthenticated, isLoading } = useAuth();
  const login = useLogin();
  const navigate = useNavigate();
  const location = useLocation();
  const returnTo = (location.state as { from?: string } | null)?.from;
  const guest = useGuestStatus(!isAuthenticated);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingMigration | null>(null);
  const destination = useRef<string | null>(null);
  /**
   * Mirrors `pending` synchronously.
   *
   * Signing in populates the session cache, which re-renders this component
   * before the state update that opens the migration prompt has been applied.
   * Without a synchronous marker the redirect below wins the race and the
   * question is never asked — the guest conversation would be silently
   * abandoned, which is precisely the outcome the prompt exists to prevent.
   */
  const migrationPending = useRef(false);

  if (isLoading) return null;
  // Held back while the migration prompt is open: navigating away first would
  // unmount the question before it could be answered.
  if (isAuthenticated && !pending && !migrationPending.current) {
    return <Navigate to={destination.current ?? '/'} replace />;
  }

  const fieldErrors = login.error instanceof ApiError ? login.error.fieldErrors() : {};

  return (
    <AuthShell
      title="Welcome back"
      subtitle="Sign in to continue your conversations."
      footer={
        <>
          Don&apos;t have an account?{' '}
          <Link to="/register" className="font-medium text-accent hover:underline">
            Create one
          </Link>
        </>
      }
    >
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          setFormError(null);
          login.mutate(
            { email, password },
            {
              onSuccess: (result) => {
                if (result.pendingGuestMigration) {
                  // Ask before taking it: this machine may not be theirs.
                  migrationPending.current = true;
                  setPending(result.pendingGuestMigration);
                  return;
                }
                destination.current = '/';
                navigate('/', { replace: true });
              },
              onError: (error) => {
                // A credential failure is not a field error — it belongs above
                // the form, not under one input.
                if (error instanceof ApiError && error.code === 'UNAUTHORIZED') {
                  setFormError(error.message);
                } else {
                  setFormError(errorMessage(error));
                }
              },
            },
          );
        }}
        className="space-y-3.5"
      >
        {formError ? (
          <div role="alert" className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2.5 text-[12.5px] text-primary">
            {formError}
          </div>
        ) : null}

        <TextInput
          label="Email"
          type="email"
          autoComplete="email"
          required
          autoFocus
          value={email}
          error={fieldErrors.email}
          onChange={(event) => setEmail(event.target.value)}
        />
        <TextInput
          label="Password"
          type="password"
          autoComplete="current-password"
          required
          value={password}
          error={fieldErrors.password}
          onChange={(event) => setPassword(event.target.value)}
        />

        <div className="flex justify-end">
          <Link to="/forgot-password" className="text-[12.5px] text-tertiary hover:text-accent hover:underline">
            Forgot password?
          </Link>
        </div>

        <Button type="submit" variant="primary" size="lg" className="w-full" loading={login.isPending}>
          Sign in
        </Button>
      </form>

      {guest.data?.active && guest.data.used > 0 ? (
        <p className="mt-4 text-center text-[12px] leading-relaxed text-tertiary">
          You have a conversation from this session. We&apos;ll ask whether to save it after you
          sign in.
        </p>
      ) : null}

      <MigrationPrompt
        pending={pending}
        onDismiss={(migrated) => {
          // Only return them to the conversation if it is now theirs. After a
          // decline it still belongs to the guest session, so that URL would
          // (correctly) read as not found.
          destination.current = migrated && returnTo ? returnTo : '/';
          migrationPending.current = false;
          setPending(null);
          navigate(destination.current, { replace: true });
        }}
      />
    </AuthShell>
  );
}

export function RegisterPage() {
  const { isAuthenticated, isLoading } = useAuth();
  const register = useRegister();
  const navigate = useNavigate();
  const location = useLocation();
  const guest = useGuestStatus(!isAuthenticated);
  const returnTo = (location.state as { from?: string } | null)?.from;
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  /**
   * Where to land once signed in.
   *
   * Held in a ref and consulted by the `isAuthenticated` guard below, because
   * that guard re-renders the instant the session cache is populated — before
   * the success handler's own `navigate` can take effect. Without it the
   * visitor is dropped on a blank new chat instead of the conversation they
   * were just promised.
   */
  const destination = useRef<string | null>(null);

  if (isLoading) return null;
  if (isAuthenticated) return <Navigate to={destination.current ?? '/'} replace />;

  const fieldErrors = register.error instanceof ApiError ? register.error.fieldErrors() : {};

  return (
    <AuthShell
      title="Create your account"
      subtitle="A workspace for thinking with AI."
      footer={
        <>
          Already have an account?{' '}
          <Link to="/login" className="font-medium text-accent hover:underline">
            Sign in
          </Link>
        </>
      }
    >
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          setFormError(null);
          register.mutate(
            { name, email, password },
            {
              onSuccess: (result) => {
                const migrated = Boolean(result.migration?.migrated);
                if (migrated) {
                  const count = result.migration!.conversations;
                  toast.success(
                    'Your conversation was saved',
                    `${count} ${count === 1 ? 'conversation is' : 'conversations are'} now in your account.`,
                  );
                }
                // Migration keeps the conversation's id, so the URL they were
                // on still resolves — they land back in the conversation they
                // were promised, not on a blank new chat.
                destination.current = migrated && returnTo ? returnTo : '/';
                navigate(destination.current, { replace: true });
              },
              onError: (error) => {
                if (error instanceof ApiError && error.code === 'CONFLICT') setFormError(error.message);
                else if (!(error instanceof ApiError && error.code === 'VALIDATION_ERROR')) {
                  setFormError(errorMessage(error));
                }
              },
            },
          );
        }}
        className="space-y-3.5"
      >
        {formError ? (
          <div role="alert" className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2.5 text-[12.5px] text-primary">
            {formError}
          </div>
        ) : null}

        <TextInput
          label="Name"
          autoComplete="name"
          required
          autoFocus
          value={name}
          error={fieldErrors.name}
          onChange={(event) => setName(event.target.value)}
        />
        <TextInput
          label="Email"
          type="email"
          autoComplete="email"
          required
          value={email}
          error={fieldErrors.email}
          onChange={(event) => setEmail(event.target.value)}
        />
        <TextInput
          label="Password"
          type="password"
          autoComplete="new-password"
          required
          hint="At least 12 characters."
          value={password}
          error={fieldErrors.password}
          onChange={(event) => setPassword(event.target.value)}
        />

        <Button type="submit" variant="primary" size="lg" className="w-full" loading={register.isPending}>
          Create account
        </Button>
      </form>

      {guest.data?.active && guest.data.used > 0 ? (
        <p className="mt-4 text-center text-[12px] leading-relaxed text-tertiary">
          Your current conversation will move to your new account.
        </p>
      ) : null}
    </AuthShell>
  );
}

export function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState<{ message: string; resetUrl?: string } | null>(null);
  const [busy, setBusy] = useState(false);

  return (
    <AuthShell
      title="Reset your password"
      subtitle="We'll send a link to your email address."
      footer={
        <Link to="/login" className="font-medium text-accent hover:underline">
          Back to sign in
        </Link>
      }
    >
      {sent ? (
        <div className="space-y-3">
          <div className="rounded-lg border border-line bg-surface px-3.5 py-3 text-[13px] leading-relaxed text-secondary">
            {sent.message}
          </div>
          {sent.resetUrl ? (
            <div className="rounded-lg border border-warning/35 bg-warning/8 px-3.5 py-3">
              <p className="text-[12px] font-medium text-primary">Development mode</p>
              <p className="mt-1 text-[12px] leading-relaxed text-tertiary">
                No mail transport is configured, so the link is shown here instead of being sent.
              </p>
              <a
                href={sent.resetUrl}
                className="mt-2 block break-all text-[12px] font-medium text-accent hover:underline"
              >
                {sent.resetUrl}
              </a>
            </div>
          ) : null}
        </div>
      ) : (
        <form
          noValidate
          onSubmit={async (event) => {
            event.preventDefault();
            setBusy(true);
            try {
              setSent(await authApi.requestPasswordReset(email));
            } catch (error) {
              toast.error('Could not send reset link', errorMessage(error));
            } finally {
              setBusy(false);
            }
          }}
          className="space-y-3.5"
        >
          <TextInput
            label="Email"
            type="email"
            autoComplete="email"
            required
            autoFocus
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
          <Button type="submit" variant="primary" size="lg" className="w-full" loading={busy}>
            Send reset link
          </Button>
        </form>
      )}
    </AuthShell>
  );
}

export function ResetPasswordPage() {
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const navigate = useNavigate();
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  if (!token) {
    return (
      <AuthShell
        title="Invalid reset link"
        subtitle="This link is missing its token. Request a new one."
        footer={
          <Link to="/forgot-password" className="font-medium text-accent hover:underline">
            Request a new link
          </Link>
        }
      >
        <span />
      </AuthShell>
    );
  }

  return (
    <AuthShell title="Choose a new password" subtitle="You'll be signed out on other devices.">
      <form
        noValidate
        onSubmit={async (event) => {
          event.preventDefault();
          setBusy(true);
          setError(undefined);
          try {
            await authApi.resetPassword(token, password);
            toast.success('Password updated', 'You can now sign in.');
            navigate('/login', { replace: true });
          } catch (caught) {
            setError(caught instanceof ApiError ? caught.message : errorMessage(caught));
          } finally {
            setBusy(false);
          }
        }}
        className="space-y-3.5"
      >
        <TextInput
          label="New password"
          type="password"
          autoComplete="new-password"
          required
          autoFocus
          hint="At least 12 characters."
          error={error}
          value={password}
          onChange={(event) => setPassword(event.target.value)}
        />
        <Button type="submit" variant="primary" size="lg" className="w-full" loading={busy}>
          Update password
        </Button>
      </form>
    </AuthShell>
  );
}

import { useEffect } from 'react';
import { Navigate, Outlet, Route, Routes, useLocation } from 'react-router-dom';
import { TooltipProvider } from '@/components/ui/Tooltip';
import { Toaster } from '@/components/ui/Toast';
import { Spinner, EmptyState } from '@/components/ui/Feedback';
import { Button } from '@/components/ui/Button';
import { watchSystemTheme } from '@/stores/theme';
import { useAuth } from '@/features/auth/useAuth';
import { useGuestStatus } from '@/features/guest/useGuest';
import { AppLayout } from '@/layouts/AppLayout';
import { ChatPage } from '@/pages/ChatPage';
import {
  ForgotPasswordPage,
  LoginPage,
  RegisterPage,
  ResetPasswordPage,
} from '@/pages/AuthPage';

/**
 * Routing and the authentication gate.
 *
 * The gate is a convenience, not a security boundary — every protected
 * response is authorised on the server. Its job is to avoid rendering a chat
 * shell that would immediately 401.
 */

function FullPageSpinner() {
  return (
    <div className="flex min-h-dvh items-center justify-center bg-canvas">
      <Spinner className="size-5" />
      <span className="sr-only">Loading</span>
    </div>
  );
}

/**
 * The application shell, for whoever is here.
 *
 * A visitor with no account is not turned away: if guest mode is enabled they
 * get the same chat surface, and `AppLayout` renders its guest variant. Only
 * when guest mode is switched off does this fall back to a sign-in redirect.
 *
 * This is a *client-side* convenience, not a security boundary — every response
 * is still authorised on the server, and a guest still cannot reach an
 * account-only route.
 */
function SessionRoutes() {
  const { user, isLoading } = useAuth();
  const guest = useGuestStatus(!isLoading && !user);
  const location = useLocation();

  if (isLoading) return <FullPageSpinner />;

  if (!user) {
    // Only the *first* load blocks. Gating on `isLoading` would also catch
    // every later refetch, unmounting the whole app each time the allowance is
    // re-read — which, combined with a refetch-on-mount, is a render loop that
    // hammers the server from the visitor's browser.
    if (!guest.isFetched) return <FullPageSpinner />;

    // Only an explicit "guest mode is off" sends someone to sign in. If the
    // status request merely *failed* — offline, rate limited, a blip — the chat
    // shell is still rendered: the server is the authority and will refuse the
    // send with a clear message. Bouncing a visitor to a login wall because one
    // background request hiccuped is a far worse outcome than a composer that
    // reports an error when they press send.
    if (guest.data && !guest.data.enabled) {
      // `state` lets the sign-in page send the user back where they were headed.
      return <Navigate to="/login" replace state={{ from: location.pathname }} />;
    }
  }

  return <AppLayout user={user ?? null} />;
}

function ChatRoute() {
  const { user } = useAuth();
  return <ChatPage user={user ?? null} />;
}

function NotFoundPage() {
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center bg-canvas px-4">
      <EmptyState
        title="Page not found"
        description="The page you were looking for doesn't exist."
        action={
          <Button variant="primary" asChild>
            <a href="/">Back to Atlas</a>
          </Button>
        }
      />
    </div>
  );
}

export default function App() {
  useEffect(() => watchSystemTheme(), []);

  return (
    <TooltipProvider delayDuration={350} skipDelayDuration={200}>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/register" element={<RegisterPage />} />
        <Route path="/forgot-password" element={<ForgotPasswordPage />} />
        <Route path="/reset-password" element={<ResetPasswordPage />} />

        <Route element={<SessionRoutes />}>
          <Route index element={<ChatRoute />} />
          <Route path="c/:id" element={<ChatRoute />} />
        </Route>

        <Route path="*" element={<NotFoundPage />} />
      </Routes>

      <Toaster />
      <Outlet />
    </TooltipProvider>
  );
}

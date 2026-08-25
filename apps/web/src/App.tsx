import { useEffect } from 'react';
import { Navigate, Outlet, Route, Routes, useLocation } from 'react-router-dom';
import { TooltipProvider } from '@/components/ui/Tooltip';
import { Toaster } from '@/components/ui/Toast';
import { Spinner, EmptyState } from '@/components/ui/Feedback';
import { Button } from '@/components/ui/Button';
import { watchSystemTheme } from '@/stores/theme';
import { useAuth } from '@/features/auth/useAuth';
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

function ProtectedRoutes() {
  const { user, isLoading, isUnauthenticated } = useAuth();
  const location = useLocation();

  if (isLoading) return <FullPageSpinner />;
  if (isUnauthenticated || !user) {
    // `state` lets the sign-in page send the user back where they were headed.
    return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  }

  return <AppLayout user={user} />;
}

function AuthedChatRoute() {
  const { user } = useAuth();
  if (!user) return null;
  return <ChatPage user={user} />;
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

        <Route element={<ProtectedRoutes />}>
          <Route index element={<AuthedChatRoute />} />
          <Route path="c/:id" element={<AuthedChatRoute />} />
        </Route>

        <Route path="*" element={<NotFoundPage />} />
      </Routes>

      <Toaster />
      <Outlet />
    </TooltipProvider>
  );
}

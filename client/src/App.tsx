import React, { useState } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { Analytics } from '@vercel/analytics/react';
import './App.css';
import OnboardingFlow, { isOnboardingMarkedDone } from './components/OnboardingFlow';
import { useWorldID } from './hooks/useWorldID';
import { useMiniKit } from './hooks/useMiniKit';
import AppLayout from './layouts/AppLayout';
import LandingPage from './pages/LandingPage';
import AboutPage from './pages/AboutPage';
import EducationPage from './pages/EducationPage';
import HomePage from './pages/HomePage';
import WorkflowPage from './pages/WorkflowPage';
import PublishProofPage from './pages/PublishProofPage';
import CreatorProofPage from './pages/CreatorProofPage';
import CreatorBadge from './pages/CreatorBadge';
import CreatorFeedPage from './pages/CreatorFeedPage';
import CreatorMePage from './pages/CreatorMePage';
import CreatorPostPage from './pages/CreatorPostPage';
import CreatorProfilePage from './pages/CreatorProfilePage';
import SubmissionReportPage from './pages/SubmissionReportPage';
import ProfessorDashboardPage from './pages/ProfessorDashboardPage';
import AdminDashboardPage from './pages/AdminDashboardPage';

/** Only mount when enabled so `/_vercel/insights/script.js` is not requested on hosts where it 404s as HTML. */
function VercelAnalyticsGate() {
  if (process.env.REACT_APP_ENABLE_VERCEL_ANALYTICS !== 'true') return null;
  return <Analytics />;
}

function App() {
  const [onboardingOpen, setOnboardingOpen] = useState(() => !isOnboardingMarkedDone());

  // MiniKit detection
  const { isInWorldApp } = useMiniKit();

  const {
    isVerified,
    worldIdProof,
    error: worldIdError,
    isLoading: worldIdLoading,
    handleVerify,
    handleError,
    verifyViaMiniKit,
    resetVerification,
  } = useWorldID();

  // Onboarding now gates only the app routes (not the marketing landing at /),
  // so a first-time visitor sees the homepage and meets onboarding when they
  // enter the app via a CTA. Rendered as the app layout's element with no
  // <Outlet/>, so child app routes stay hidden until onboarding completes.
  const onboardingEl = (
    <OnboardingFlow
      worldIdProps={{
        isVerified,
        worldIdProof,
        error: worldIdError,
        isLoading: worldIdLoading,
        onVerify: handleVerify,
        onError: handleError,
        onVerifyMiniKit: verifyViaMiniKit,
        isInWorldApp,
      }}
      onComplete={() => setOnboardingOpen(false)}
    />
  );

  const writeEl = (
    <HomePage
      isInWorldApp={isInWorldApp}
      onVerifyMiniKit={verifyViaMiniKit}
      isVerified={isVerified}
      worldIdProof={worldIdProof}
      worldIdError={worldIdError}
      worldIdLoading={worldIdLoading}
      onWorldIdVerify={handleVerify}
      onWorldIdError={handleError}
      onWorldIdReset={resetVerification}
      focusWriting
    />
  );

  return (
    <BrowserRouter>
      <div className="App">
        <Routes>
          <Route path="/" element={<LandingPage />} />
          <Route path="/about" element={<AboutPage />} />
          {/* Education is a marketing surface (like /about), rendered bare. */}
          <Route path="/education" element={<EducationPage />} />
          {/* The badge must render bare (no app chrome) so it embeds cleanly in
              an <iframe>; it stays outside the app layout. */}
          <Route path="/badge" element={<CreatorBadge />} />
          {/* Shareable report link + professor dashboard render bare (no student
              onboarding gate, no app chrome). Access control is server-side: the
              report shows a summary to all and full detail only to a signed-in
              professor. */}
          <Route path="/s/:slug" element={<SubmissionReportPage />} />
          {/* Shareable professor login. Same surface as /dashboard: signed-out
              professors get the sign-in screen, signed-in ones land on their
              dashboard. */}
          <Route path="/login" element={<ProfessorDashboardPage />} />
          <Route path="/dashboard" element={<ProfessorDashboardPage />} />
          {/* Internal usage overview. The server only answers for usernames listed
              in ADMIN_USERNAMES; signed-out visitors are sent to /login. */}
          <Route path="/admin" element={<AdminDashboardPage />} />
          {/* Creator surfaces are NOT behind the student onboarding/World-ID wall.
              Sign-up is Privy-only (World ID is an opt-in badge), so these render
              in the app chrome for everyone. */}
          <Route element={<AppLayout />}>
            <Route path="/creator" element={<CreatorProofPage />} />
            <Route path="/feed" element={<CreatorFeedPage />} />
            <Route path="/feed/:entryId" element={<CreatorPostPage />} />
            <Route path="/me" element={<CreatorMePage />} />
            <Route path="/c/:handle" element={<CreatorProfilePage />} />
          </Route>
          {/* Student surfaces keep the World-ID onboarding gate. */}
          <Route element={onboardingOpen ? onboardingEl : <AppLayout />}>
            <Route path="/write" element={writeEl} />
            <Route path="/workflow" element={<WorkflowPage />} />
            <Route path="/publish" element={<PublishProofPage />} />
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
        <VercelAnalyticsGate />
      </div>
    </BrowserRouter>
  );
}

export default App;

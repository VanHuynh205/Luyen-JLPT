import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import ReactDOM from "react-dom/client";
import App from "./App";
import { AccountProgress } from "./adapters/auth/AccountProgress";
import { AuthProvider } from "./adapters/auth/session";
import { shouldRetryExamQuery } from "./adapters/content-pack/examSource";
import { isQuickLookupOverlayWindow } from "./adapters/native/windowContext";
import { NativeUpdates } from "./components/NativeUpdates";
import { PwaUpdatePrompt } from "./components/PwaUpdatePrompt";
import { Toaster } from "./components/ui/sonner";
import { ContentProvider } from "./hooks/useContent";
import { useThemePreference } from "./hooks/useThemePreference";
import "./index.css";
import { ToriiCorridorStage } from "./scene/ToriiCorridorStage";

BigInt.prototype.toJSON = function () {
  return this.toString();
};

declare global {
  interface BigInt {
    toJSON(): string;
  }
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 60_000,
      gcTime: 10 * 60_000,
      refetchOnWindowFocus: false,
      retry: shouldRetryExamQuery,
    },
  },
});

function PersistentAppOverlays() {
  const { resolved } = useThemePreference();
  const isQuickLookup = isQuickLookupOverlayWindow();
  return (
    <>
      <Toaster theme={resolved} position="top-center" closeButton />
      {!isQuickLookup && (
        <>
          <NativeUpdates />
          <PwaUpdatePrompt />
        </>
      )}
    </>
  );
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={queryClient}>
    <ToriiCorridorStage />
    <AuthProvider>
      <ContentProvider>
        <PersistentAppOverlays />
        <AccountProgress>
          <App />
        </AccountProgress>
      </ContentProvider>
    </AuthProvider>
  </QueryClientProvider>,
);

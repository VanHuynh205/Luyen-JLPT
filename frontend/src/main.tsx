import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import ReactDOM from "react-dom/client";
import App from "./App";
import { AccountProgress } from "./adapters/auth/AccountProgress";
import { AuthProvider } from "./adapters/auth/session";
import { shouldRetryExamQuery } from "./adapters/content-pack/examSource";
import { ContentProvider } from "./hooks/useContent";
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

ReactDOM.createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={queryClient}>
    <ToriiCorridorStage />
    <AuthProvider>
      <ContentProvider>
        <AccountProgress>
          <App />
        </AccountProgress>
      </ContentProvider>
    </AuthProvider>
  </QueryClientProvider>,
);

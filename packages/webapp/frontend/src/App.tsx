import { BrowserRouter, Routes, Route } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { IssuesPage } from "./pages/IssuesPage";
import { IssueDetailPage } from "./pages/IssueDetailPage";
import { UsersPage } from "./pages/UsersPage";
import { RoadmapsPage } from "./pages/RoadmapsPage";
import { TrackerGate } from "./components/TrackerGate";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      refetchOnWindowFocus: true,
    },
  },
});

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <TrackerGate>
          <Routes>
            <Route path="/" element={<IssuesPage />} />
            <Route path="/issues/:id" element={<IssueDetailPage />} />
            <Route path="/users" element={<UsersPage />} />
            <Route path="/roadmaps" element={<RoadmapsPage />} />
          </Routes>
        </TrackerGate>
      </BrowserRouter>
    </QueryClientProvider>
  );
}

export default App;

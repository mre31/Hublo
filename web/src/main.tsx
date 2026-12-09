import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import './styles/fonts.css';
import './styles/index.css';
import { initializeApi } from './api/client';
import { ApiError } from './api/types';
import { App } from './App';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      refetchOnWindowFocus: false,
      // A 4xx or "docker unavailable" will not fix itself in the next few seconds.
      retry: (count, err) =>
        err instanceof ApiError && (err.status < 500 || err.code === 'docker_unavailable') ? false : count < 1,
    },
  },
});

void initializeApi().then(() => {
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <QueryClientProvider client={queryClient}>
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </QueryClientProvider>
    </React.StrictMode>,
  );
});

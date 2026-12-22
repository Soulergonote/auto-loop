import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { WagmiProvider } from 'wagmi'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { wagmiConfig } from './chain/wagmi'
import { App } from './app/App'
import { loadScannerSnapshot } from './services/scannerSnapshot'
import { persistLocalCache, restoreLocalCache } from './services/localCache'
import './styles.css'

const queryClient = new QueryClient()
// D4: last visit's readings, kept in this browser (waited for briefly, so the first screen already shows them)
const restored = restoreLocalCache(queryClient).then(() => persistLocalCache(queryClient))
// D1: the Scanner's hourly snapshot, shown at once while the live reads run (a newer local reading wins)
void restored.then(() => loadScannerSnapshot(queryClient))

await Promise.race([restored, new Promise((ok) => setTimeout(ok, 300))])
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <WagmiProvider config={wagmiConfig}>
      <QueryClientProvider client={queryClient}>
        <App />
      </QueryClientProvider>
    </WagmiProvider>
  </StrictMode>,
)

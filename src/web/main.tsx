import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <main>
      <h1>Qalyp Proof</h1>
      <p>Private bids. Verifiable deadlines.</p>
    </main>
  </StrictMode>,
);

import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The dev server proxies the API and WebSocket to the Node server on :4000.
// While the API is still starting (or restarting under --watch) the proxy gets ECONNREFUSED;
// socket.io just retries, so report that once as a quiet line instead of a stack trace.
let waiting = false;
const quietWhileApiStarts = (proxy) => {
  proxy.on('error', (err, _req, res) => {
    const refused = err.code === 'ECONNREFUSED' || err.errors?.some((e) => e.code === 'ECONNREFUSED');
    if (!refused) return console.error('[proxy]', err.message);
    if (!waiting) console.log('[proxy] waiting for the API on :4000…');
    waiting = true;
    if (res && 'writeHead' in res && !res.headersSent) {
      res.writeHead(503, { 'Content-Type': 'text/plain' });
      res.end('API starting');
    } else res?.destroy?.();
  });
  proxy.on('proxyRes', () => (waiting = false));
};

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    // Listen on the network too, so other computers and phones on the same Wi-Fi can open
    // http://<this computer's IP>:5173 (npm run doctor prints the address).
    host: true,
    proxy: {
      '/api': { target: 'http://localhost:4000', configure: quietWhileApiStarts },
      '/desktop': { target: 'http://localhost:4000', configure: quietWhileApiStarts },
      '/socket.io': { target: 'http://localhost:4000', ws: true, configure: quietWhileApiStarts },
    },
  },
});

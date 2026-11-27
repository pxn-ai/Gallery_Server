const express = require('express');
const path = require('path');
const config = require('./src/config');
const apiRoutes = require('./src/routes/api');
const { scanMedia } = require('./src/scanner');
const aiIndexer = require('./src/ai/indexer');
const { startThumbPrewarmer } = require('./src/thumbnailer');

const PORT = config.PORT;
const HOST = '0.0.0.0';

const app = express();

// Middleware
app.use(express.json());

// Serve static frontend
app.use(express.static(path.join(__dirname, 'public'), {
  maxAge: '1h',
}));

// API routes
app.use('/api', apiRoutes);

// SPA fallback — serve index.html for unknown routes
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Start server
app.listen(PORT, HOST, async () => {
  const hostname = require('os').hostname();
  const localUrl = `http://${hostname}.local:${PORT}`;

  console.log(`
  ╔══════════════════════════════════════════════════════╗
  ║           🖼️  Gallery Server v2 Running               ║
  ╠══════════════════════════════════════════════════════╣
  ║                                                      ║
  ║  Local:   http://localhost:${PORT}                     ║
  ║  Network: ${localUrl.padEnd(40)}║
  ║  IP:      http://${getLocalIP()}:${PORT}                  ║
  ║                                                      ║
  ║  Open the Network URL on your phone to browse! 📱    ║
  ╚══════════════════════════════════════════════════════╝
  `);

  // Ensure the independent background AI face-indexer daemon is running
  console.log('🧠 Ensuring background AI face-indexer daemon is active...');
  aiIndexer.ensureDaemonRunning();

  // Start gentle idle thumbnail pre-warmer
  startThumbPrewarmer();

  // Run initial scan non-blocking in background
  console.log('🔍 Starting initial media scan...\n');
  scanMedia().catch(err => {
    console.error('Initial scan failed:', err.message);
  });
});

/**
 * Get local network IP address
 */
function getLocalIP() {
  const os = require('os');
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) {
        return iface.address;
      }
    }
  }
  return 'localhost';
}

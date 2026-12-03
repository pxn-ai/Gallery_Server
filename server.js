const express = require('express');
const path = require('path');
const config = require('./src/config');
const apiRoutes = require('./src/routes/api');
const shareRoutes = require('./src/routes/share');
const { scanMedia } = require('./src/scanner');
const aiIndexer = require('./src/ai/indexer');
const { startThumbPrewarmer } = require('./src/thumbnailer');
const { startTrashAutoPurgeScheduler } = require('./src/services/file-ops');

const PORT = config.PORT;
const HOST = '0.0.0.0';

const app = express();

// Middleware
app.use(express.json({ limit: '2mb' }));

// Ensure sw.js never stays stale in HTTP cache
app.get('/sw.js', (req, res) => {
  res.set('Cache-Control', 'no-cache');
  res.sendFile(path.join(__dirname, 'public', 'sw.js'));
});

// Serve static frontend
app.use(express.static(path.join(__dirname, 'public'), {
  maxAge: '1h',
}));

// API routes
app.use('/api/s', shareRoutes);
app.use('/api', apiRoutes);

// Public scoped share viewer page
app.get('/s/:token', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'share.html'));
});

// SPA fallback — serve index.html for unknown routes
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Start server with automatic free-port fallback on EADDRINUSE
function startServer(port, attemptsLeft = 10) {
  const srv = app.listen(port, HOST, async () => {
    const hostname = require('os').hostname();
    const localUrl = `http://${hostname}.local:${port}`;

    console.log(`
  ╔══════════════════════════════════════════════════════╗
  ║           🖼️  Gallery Server v2 Running               ║
  ╠══════════════════════════════════════════════════════╣
  ║                                                      ║
  ║  Local:   http://localhost:${port}                     ║
  ║  Network: ${localUrl.padEnd(40)}║
  ║  IP:      http://${getLocalIP()}:${port}                  ║
  ║                                                      ║
  ║  Open the Network URL on your phone to browse! 📱    ║
  ╚══════════════════════════════════════════════════════╝
  `);

    // Ensure all 5 independent background AI daemons are active
    console.log('🧠 Ensuring background AI daemons (face, location, caption, duplicate, clutter) are active...');
    aiIndexer.ensureAllDaemonsRunning();

    // Start 30-day Recycle Bin auto-purge scheduler
    startTrashAutoPurgeScheduler();

    // Start gentle idle thumbnail pre-warmer
    startThumbPrewarmer();

    // Run initial scan non-blocking in background
    console.log('🔍 Starting initial media scan...\n');
    scanMedia().catch(err => {
      console.error('Initial scan failed:', err.message);
    });
  });

  srv.once('error', (err) => {
    if (err.code === 'EADDRINUSE' && attemptsLeft > 0) {
      console.warn(`⚠️  Port ${port} is already in use — trying free port ${port + 1}...`);
      startServer(port + 1, attemptsLeft - 1);
    } else {
      console.error(`❌ Server failed to bind port ${port}: ${err.message}`);
      process.exit(1);
    }
  });
}

startServer(PORT);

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

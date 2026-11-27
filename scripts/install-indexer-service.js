/**
 * Install and enable the always-on systemd --user background service
 * for the AI face-indexer daemon so face indexing runs even when server.js is stopped.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT_DIR = path.resolve(__dirname, '..');
const DAEMON_PATH = path.join(ROOT_DIR, 'src', 'ai', 'daemon.js');
const SERVICE_NAME = 'gallery-face-indexer.service';
const USER_SYSTEMD_DIR = path.join(os.homedir(), '.config', 'systemd', 'user');
const SERVICE_PATH = path.join(USER_SYSTEMD_DIR, SERVICE_NAME);

function install() {
  fs.mkdirSync(USER_SYSTEMD_DIR, { recursive: true });

  const unitContent = `[Unit]
Description=Gallery Server Always-On AI Face Indexer
After=network-online.target

[Service]
Type=simple
WorkingDirectory=${ROOT_DIR}
ExecStart=${process.execPath} ${DAEMON_PATH}
Restart=always
RestartSec=5
Nice=10
Environment=NODE_ENV=production

[Install]
WantedBy=default.target
`;

  fs.writeFileSync(SERVICE_PATH, unitContent);
  console.log(`✅ Wrote systemd user unit: ${SERVICE_PATH}`);

  execFileSync('systemctl', ['--user', 'daemon-reload'], { stdio: 'inherit' });
  execFileSync('systemctl', ['--user', 'enable', '--now', SERVICE_NAME], { stdio: 'inherit' });

  try {
    const user = os.userInfo().username;
    execFileSync('loginctl', ['enable-linger', user], { stdio: 'pipe' });
    console.log(`✅ Enabled lingering for user ${user} (runs across logout/boot)`);
  } catch (err) {
    console.warn(`⚠ Could not enable loginctl linger automatically (${err.message}); service will still run for active user sessions.`);
  }

  console.log('\n📋 Service status:');
  execFileSync('systemctl', ['--user', 'status', SERVICE_NAME, '--no-pager'], { stdio: 'inherit' });
}

install();

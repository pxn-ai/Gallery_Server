/**
 * Install and enable all five always-on systemd --user background services:
 *   - gallery-face-indexer.service
 *   - gallery-location-indexer.service
 *   - gallery-caption-indexer.service
 *   - gallery-duplicate-indexer.service
 *   - gallery-clutter-indexer.service
 *
 * Includes CPUQuota, MemoryMax, and Nice directives to keep Raspberry Pi responsive.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT_DIR = path.resolve(__dirname, '..');
const USER_SYSTEMD_DIR = path.join(os.homedir(), '.config', 'systemd', 'user');

const SERVICES = [
  {
    name: 'gallery-face-indexer.service',
    description: 'Gallery Server Always-On AI Face Recognition Daemon',
    scriptPath: path.join(ROOT_DIR, 'src', 'ai', 'daemon.js'),
    nice: 10,
    cpuQuota: '120%',
    memoryHigh: '550M',
    memoryMax: '768M',
  },
  {
    name: 'gallery-location-indexer.service',
    description: 'Gallery Server Always-On AI Location Prediction Daemon',
    scriptPath: path.join(ROOT_DIR, 'src', 'ai', 'location-daemon.js'),
    nice: 12,
    cpuQuota: '80%',
    memoryHigh: '384M',
    memoryMax: '512M',
  },
  {
    name: 'gallery-caption-indexer.service',
    description: 'Gallery Server Always-On AI Caption Suggestion Daemon',
    scriptPath: path.join(ROOT_DIR, 'src', 'ai', 'caption-daemon.js'),
    nice: 15,
    cpuQuota: '160%',
    memoryHigh: '1650M',
    memoryMax: '2500M',
  },
  {
    name: 'gallery-duplicate-indexer.service',
    description: 'Gallery Server Always-On Duplicate Detection Daemon',
    scriptPath: path.join(ROOT_DIR, 'src', 'ai', 'duplicate-daemon.js'),
    nice: 14,
    cpuQuota: '70%',
    memoryHigh: '256M',
    memoryMax: '420M',
  },
  {
    name: 'gallery-clutter-indexer.service',
    description: 'Gallery Server Always-On Clutter & Document Organizer Daemon',
    scriptPath: path.join(ROOT_DIR, 'src', 'ai', 'clutter-daemon.js'),
    nice: 14,
    cpuQuota: '70%',
    memoryHigh: '256M',
    memoryMax: '420M',
  },
];

function buildUnitContent(svc) {
  return `[Unit]
Description=${svc.description}
After=network-online.target

[Service]
Type=simple
WorkingDirectory=${ROOT_DIR}
ExecStart=${process.execPath} ${svc.scriptPath}
Restart=always
RestartSec=6
Nice=${svc.nice}
CPUQuota=${svc.cpuQuota}
MemoryHigh=${svc.memoryHigh}
MemoryMax=${svc.memoryMax}
Environment=NODE_ENV=production

[Install]
WantedBy=default.target
`;
}

function install() {
  fs.mkdirSync(USER_SYSTEMD_DIR, { recursive: true });

  for (const svc of SERVICES) {
    const unitPath = path.join(USER_SYSTEMD_DIR, svc.name);
    fs.writeFileSync(unitPath, buildUnitContent(svc));
    console.log(`✅ Wrote systemd user unit: ${unitPath}`);
  }

  execFileSync('systemctl', ['--user', 'daemon-reload'], { stdio: 'inherit' });

  for (const svc of SERVICES) {
    execFileSync('systemctl', ['--user', 'enable', '--now', svc.name], { stdio: 'inherit' });
  }

  try {
    const user = os.userInfo().username;
    execFileSync('loginctl', ['enable-linger', user], { stdio: 'pipe' });
    console.log(`✅ Enabled lingering for user ${user} (daemons run across logout/boot)`);
  } catch (err) {
    console.warn(`⚠ Could not enable loginctl linger automatically (${err.message}); services will still run for active user sessions.`);
  }

  console.log('\n📋 Installed AI services status:');
  for (const svc of SERVICES) {
    try {
      execFileSync('systemctl', ['--user', 'status', svc.name, '--no-pager', '-n', '5'], { stdio: 'inherit' });
    } catch (_) {}
  }
}

if (require.main === module) {
  install();
}

module.exports = { SERVICES, install };

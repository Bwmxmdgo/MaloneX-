module.exports = {
  apps: [{
    name: 'malonex',
    script: 'index.js',
    interpreter: 'node',
    node_args: '--experimental-specifier-resolution=node',
    instances: 1,
    autorestart: true,
    watch: false,
    max_memory_restart: '800M',
    // No error_file/out_file overrides: PM2's default ~/.pm2/logs/malonex-*.log
    // keep startup crashes and runtime errors visible (never pipe to /dev/null —
    // hidden logs made panel deployments undiagnosable).
    merge_logs: false,
    env: {
      NODE_ENV: 'production'
    }
  }]
};

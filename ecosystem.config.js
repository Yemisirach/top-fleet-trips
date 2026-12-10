module.exports = {
  apps: [
    {
      name: 'fleet-api',
      script: '/root/top-fleet-trips/backend/start_api.sh',
      cwd: '/root/top-fleet-trips/backend',
      watch: false,
      max_restarts: 10,
      min_uptime: '10s',
      restart_delay: 5000,
      exec_mode: 'fork'
    },
    {
      name: 'fleet-gps-worker',
      script: 'workers/mayet_scraper.py',
      cwd: '/root/top-fleet-trips',
      interpreter: '/usr/bin/python3',
      interpreter_args: '-u',
      env: {
        PYTHONPATH: '/root/top-fleet-trips/backend'
      },
      env_file: '/root/top-fleet-trips/backend/.env',
      watch: false,
      max_restarts: 10,
      min_uptime: '30s',
      restart_delay: 10000,
      exec_mode: 'fork'
    },
    {
      name: 'fleet-snapshot-worker',
      script: 'workers/snapshot_builder.py',
      cwd: '/root/top-fleet-trips',
      interpreter: '/usr/bin/python3',
      interpreter_args: '-u',
      env: {
        PYTHONPATH: '/root/top-fleet-trips/backend',
        API_BASE: 'http://localhost:8004'
      },
      env_file: '/root/top-fleet-trips/backend/.env',
      watch: false,
      max_restarts: 10,
      min_uptime: '30s',
      restart_delay: 10000,
      exec_mode: 'fork'
    },
    {
      name: 'fleet-sync-worker',
      script: 'workers/sync.py',
      cwd: '/root/top-fleet-trips',
      interpreter: '/usr/bin/python3',
      interpreter_args: '-u',
      env: {
        PYTHONPATH: '/root/top-fleet-trips/backend'
      },
      env_file: '/root/top-fleet-trips/backend/.env',
      watch: false,
      max_restarts: 10,
      min_uptime: '30s',
      restart_delay: 10000,
      exec_mode: 'fork'
    },
    {
      name: 'fleet-store-loop',
      script: 'workers/store_loop.py',
      cwd: '/root/top-fleet-trips',
      interpreter: '/usr/bin/python3',
      interpreter_args: '-u',
      env: {
        PYTHONPATH: '/root/top-fleet-trips/backend'
      },
      env_file: '/root/top-fleet-trips/backend/.env',
      watch: false,
      max_restarts: 10,
      min_uptime: '60s',
      restart_delay: 15000,
      exec_mode: 'fork'
    }
  ]
};

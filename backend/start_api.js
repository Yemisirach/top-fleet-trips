const { spawn } = require('child_process');

// Set environment variables
process.env.FLEET_INSECURE_DEV = '1';
process.env.FLEET_USERS = 'danat.yoh:$2b$12$gJT/5BY9fdBpnf0fN5CznOAGI81dMgcrSnc8jaoTMxzxLueWClQsC,alula.yem:123,barbra.sem:123,getnet.topwhaterethiopia.com:$2b$12$bt2EBcqFsH8hIuFkl5NMJOWf9hn79PKVeT/J2O7..VG8MKPE0tRUC,abebe:top123,abebe melaku:top123,abebe.melaku:top123,achalu:top123,achalu jifara:top123,achalu.jifara:top123,bilisuma:top123,bilisuma getachew:top123,bilisuma.getachew:top123,dawit:top123,dawit gelana:top123,dawit.gelana:top123,eyuel:top123,eyuel h:top123,eyuel h.:top123,eyuel.h:top123,eyuel.hib:top123,hikma:top123,hikma k:top123,hikma k.:top123,hikma.k:top123,kerudin:top123,kerudin j:top123,kerudin j.:top123,kerudin.j:top123,ketoran:top123,ketoran tamana:top123,ketoran.tamana:top123,minase:top123,minase z:top123,minase z.:top123,minase.z:top123,minase.zew:top123,nigatu:top123,nigatu b:top123,nigatu b.:top123,nigatu.b:top123';
process.env.PYTHONPATH = '/root/top-fleet-trips/backend';

// Spawn uvicorn
const child = spawn('/usr/bin/python3', ['-m', 'uvicorn', 'app.main:app', '--host', '0.0.0.0', '--port', '8004'], {
  cwd: '/root/top-fleet-trips/backend',
  stdio: 'inherit',
  env: process.env
});

child.on('exit', (code) => {
  console.log(`uvicorn exited with code ${code}`);
  process.exit(code);
});

child.on('error', (err) => {
  console.error('Failed to start uvicorn:', err);
  process.exit(1);
});

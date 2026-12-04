import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { registerAccessGate } from './access.js';

const cfg = loadConfig();
const { app } = await buildApp({ config: cfg });
registerAccessGate(app, process.env.MIFTAH_ACCESS_CODE || '', cfg.secureCookies);
await app.listen({ port: cfg.port, host: cfg.host });
app.log.info(`مفتاح يعمل على http://localhost:${cfg.port} (demo=${cfg.demoMode}, rollout=${cfg.flag.rollout})`);

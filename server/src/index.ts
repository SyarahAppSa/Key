import { buildApp } from './app.js';
import { loadConfig } from './config.js';

const cfg = loadConfig();
const { app } = await buildApp({ config: cfg });
await app.listen({ port: cfg.port, host: cfg.host });
app.log.info(`مفتاح يعمل على http://localhost:${cfg.port} (demo=${cfg.demoMode}, rollout=${cfg.flag.rollout})`);

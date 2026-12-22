'use strict';
// MASH-SMS-GATEAWAY entry point. Credit: MASHWOOD CREATIONS
process.removeAllListeners('warning'); // silence node:sqlite experimental notice
const config = require('./config');
const { createApp, startSweeper } = require('./app');

const app = createApp();
startSweeper();
const server = app.listen(config.port, () => {
  console.log(`MASH-SMS-GATEAWAY listening on :${config.port} (${config.env})`);
  console.log(`WhatsApp primary endpoint ${config.whatsapp.sender} [${config.whatsapp.live ? 'live' : 'sandbox'}]`);
});

function shutdown() {
  server.close(() => { require('./db').close(); process.exit(0); });
  setTimeout(() => process.exit(1), 5000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

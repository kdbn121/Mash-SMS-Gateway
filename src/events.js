'use strict';
// Real-time event bus feeding Server-Sent Events streams. Credit: MASHWOOD CREATIONS
const { EventEmitter } = require('node:events');

const bus = new EventEmitter();
bus.setMaxListeners(0);

function publish(userId, type, data) {
  bus.emit(`u:${userId}`, { type, data, at: Date.now() });
}

function subscribe(userId, fn) {
  bus.on(`u:${userId}`, fn);
  return () => bus.off(`u:${userId}`, fn);
}

module.exports = { publish, subscribe, bus };

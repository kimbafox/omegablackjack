const events = [];
const MAX_EVENTS = 30;

function recordFailure(status, message = "Una petición falló en el servidor.") {
  events.unshift({ at: new Date().toISOString(), status, message });
  if (events.length > MAX_EVENTS) events.pop();
}

function recentFailures() {
  return events.slice();
}

module.exports = { recordFailure, recentFailures };

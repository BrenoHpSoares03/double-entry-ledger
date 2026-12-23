import { createServer, type Server } from 'node:http';
import type { Registry } from 'prom-client';

/** Serves metrics on a port of their own, so a gateway in front of the API never exposes them. */
export function serveMetrics(registry: Registry, port: number): Server {
  return createServer(async (request, response) => {
    if (request.url !== '/metrics') {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'content-type': registry.contentType }).end(await registry.metrics());
  }).listen(port);
}

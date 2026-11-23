import http, { type Server } from 'node:http';

export type WorkerReadinessCheck = () => Promise<Record<string, 'up' | 'down'>>;

export class WorkerHealthServer {
  private server: Server | null = null;

  constructor(
    private readonly port: number,
    private readonly checkDependencies: WorkerReadinessCheck
  ) {}

  async start(): Promise<void> {
    this.server = http.createServer(async (req, res) => {
      if (req.url === '/health/live') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            status: 'ok',
            service: 'telemetry-worker',
            timestamp: new Date().toISOString(),
          })
        );
        return;
      }

      if (req.url === '/health/ready') {
        const dependencies = await this.checkDependencies();
        const allUp = Object.values(dependencies).every((v) => v === 'up');
        res.writeHead(allUp ? 200 : 503, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            status: allUp ? 'ok' : 'unavailable',
            service: 'telemetry-worker',
            timestamp: new Date().toISOString(),
            dependencies,
          })
        );
        return;
      }

      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => {
      this.server!.listen(this.port, '0.0.0.0', () => resolve());
    });
  }

  async stop(): Promise<void> {
    if (!this.server) return;
    await new Promise<void>((resolve, reject) => {
      this.server!.close((err) => (err ? reject(err) : resolve()));
    });
  }
}

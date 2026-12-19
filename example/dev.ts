/** Import the HTML so Bun can watch the browser entry and its transitive imports. */
import page from './dev.html'
import inspect from './tools.html'

const server = Bun.serve({
  hostname: '127.0.0.1',
  port: Number(process.env['PORT'] ?? 3000),
  development: true,
  routes: { '/': process.argv.includes('--tools') ? inspect : page },
})
console.log(server.url.href)

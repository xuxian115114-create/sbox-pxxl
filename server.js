// VLESS + WS node (sing-box core) with an HTTP front that also serves the subscription.
// Front HTTP server listens on $PORT (platform), proxies everything to sing-box on 127.0.0.1:10001,
// except GET /<SUB_TOKEN> which returns the subscription (base64, or ?clash for Clash YAML).
const http = require('http');
const net = require('net');
const fs = require('fs');
const { spawn, execSync } = require('child_process');

const PORT = parseInt(process.env.PORT || '3000', 10);
const UUID = process.env.UUID || '';
const WSPATH = process.env.WSPATH || '/ray';
const SUB_TOKEN = process.env.SUB_TOKEN || 'sub';
const SB_PORT = 10001;
const SB_VER = '1.12.12';

function ensureSingBox() {
  if (fs.existsSync('./sing-box')) return;
  const arch = process.arch === 'arm64' ? 'arm64' : 'amd64';
  const url = `https://github.com/SagerNet/sing-box/releases/download/v${SB_VER}/sing-box-${SB_VER}-linux-${arch}.tar.gz`;
  execSync(`curl -sL -o sb.tar.gz ${url} && tar xzf sb.tar.gz --strip-components=1 && rm sb.tar.gz`, { stdio: 'inherit' });
}

function startSingBox() {
  const cfg = {
    log: { disabled: true },
    inbounds: [{
      type: 'vless', tag: 'vless-ws', listen: '127.0.0.1', listen_port: SB_PORT,
      users: [{ uuid: UUID }],
      transport: { type: 'ws', path: WSPATH }
    }],
    outbounds: [{ type: 'direct', tag: 'direct' }],
    route: { final: 'direct' }
  };
  fs.writeFileSync('./config.json', JSON.stringify(cfg));
  const sb = spawn('./sing-box', ['run', '-c', 'config.json'], { stdio: 'inherit' });
  sb.on('exit', (c) => { console.log('sing-box exited', c); setTimeout(startSingBox, 3000); });
}

function cleanHost(h) { return (h || '').split(':')[0]; }

function nodeLink(host) {
  host = cleanHost(host);
  return `vless://${UUID}@${host}:443?encryption=none&security=tls&sni=${host}&type=ws&host=${host}&path=${encodeURIComponent(WSPATH)}#Pxxl-Paris-WS`;
}

function clashYaml(host) {
  host = cleanHost(host);
  return [
    'proxies:',
    '  - name: Pxxl-Paris-WS',
    '    type: vless',
    `    server: ${host}`,
    '    port: 443',
    `    uuid: ${UUID}`,
    '    network: ws',
    '    tls: true',
    '    udp: true',
    `    servername: ${host}`,
    '    ws-opts:',
    `      path: ${WSPATH}`,
    '      headers:',
    `        Host: ${host}`,
    'proxy-groups:',
    '  - name: PROXY',
    '    type: select',
    '    proxies: [Pxxl-Paris-WS, DIRECT]',
    'rules:',
    '  - MATCH,PROXY',
    ''
  ].join('\n');
}

const server = http.createServer((req, res) => {
  const host = req.headers.host || '';
  if (req.url === '/' + SUB_TOKEN || req.url.startsWith('/' + SUB_TOKEN + '?')) {
    if (req.url.includes('clash')) {
      res.writeHead(200, { 'Content-Type': 'text/yaml; charset=utf-8' });
      res.end(clashYaml(host));
    } else {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(Buffer.from(nodeLink(host) + '\n').toString('base64'));
    }
    return;
  }
  const up = http.request({ host: '127.0.0.1', port: SB_PORT, path: req.url, method: req.method, headers: req.headers }, (upRes) => {
    res.writeHead(upRes.statusCode, upRes.headers);
    upRes.pipe(res);
  });
  up.on('error', () => { res.writeHead(502); res.end('upstream down'); });
  req.pipe(up);
});

server.on('upgrade', (req, socket, head) => {
  const up = net.connect(SB_PORT, '127.0.0.1', () => {
    const lines = [`${req.method} ${req.url} HTTP/${req.httpVersion}`];
    for (let i = 0; i < req.rawHeaders.length; i += 2) lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
    up.write(lines.join('\r\n') + '\r\n\r\n');
    if (head && head.length) up.write(head);
    up.pipe(socket);
    socket.pipe(up);
  });
  up.on('error', () => socket.destroy());
  socket.on('error', () => up.destroy());
});

ensureSingBox();
startSingBox();
server.listen(PORT, '0.0.0.0', () => console.log('front listening on', PORT));

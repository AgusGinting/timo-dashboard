// A minimal server side of RFC 6455, enough for the robot's live position stream (robot → server text frames).
// The server sends only pong, close, and short text nudges (≤ 125 bytes, e.g. {"type":"settings_changed"}).
import crypto from 'node:crypto';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

/**
 * Completes the upgrade on `socket` and calls onText for every text frame.
 * Closes on anything outside that small protocol: binary, fragmented messages, unmasked or oversized frames.
 * Returns { close(code), text(str) }, or null if the request was not a WebSocket upgrade.
 */
export function acceptWebSocket(req, socket, head, { onText, onClose, maxFrame = 4096, idleMs = 60_000 }) {
  const key = req.headers['sec-websocket-key'];
  if (!key || String(req.headers.upgrade).toLowerCase() !== 'websocket') {
    socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    return null;
  }
  const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  socket.setNoDelay(true);

  let buf = Buffer.from(head ?? []);
  let closed = false;
  const send = (op, payload = Buffer.alloc(0)) => { // server frames are unmasked; ours are all ≤ 125 bytes
    if (socket.writable) socket.write(Buffer.concat([Buffer.from([0x80 | op, payload.length]), payload]));
  };
  const close = (code = 1000) => {
    if (closed) return;
    closed = true;
    const p = Buffer.alloc(2);
    p.writeUInt16BE(code);
    send(8, p);
    socket.end();
    onClose?.();
  };

  function parse() {
    while (!closed && buf.length >= 2) {
      const fin = (buf[0] & 0x80) !== 0;
      const op = buf[0] & 0x0f;
      let len = buf[1] & 0x7f;
      let off = 2;
      if (len === 126) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (buf.length < 10) return;
        const big = buf.readBigUInt64BE(2);
        if (big > BigInt(maxFrame)) return close(1009);
        len = Number(big);
        off = 10;
      }
      if (!(buf[1] & 0x80) || buf[0] & 0x70) return close(1002); // clients must mask; no extensions were negotiated
      if (len > maxFrame) return close(1009);
      if (buf.length < off + 4 + len) return; // the rest of the frame is still on its way
      const mask = buf.subarray(off, off + 4);
      const data = Buffer.from(buf.subarray(off + 4, off + 4 + len));
      for (let i = 0; i < len; i++) data[i] ^= mask[i & 3];
      buf = buf.subarray(off + 4 + len);
      if (op === 1 && fin) onText(data.toString('utf8'));
      else if (op === 9) send(10, data.subarray(0, 125)); // ping → pong with the same payload
      else if (op === 10) continue; // a pong needs nothing
      else if (op === 8) return close(1000);
      else return close(op === 2 ? 1003 : 1002); // binary, continuation (fragmented message) or unknown
    }
  }

  socket.setTimeout(idleMs, () => close(1001)); // the robot pings every 20 s, so 60 s of silence means it is gone
  socket.on('data', (chunk) => { buf = Buffer.concat([buf, chunk]); parse(); });
  socket.on('close', () => { if (!closed) { closed = true; onClose?.(); } });
  socket.on('error', () => socket.destroy());
  parse();
  return { close, text: (s) => { if (!closed) send(1, Buffer.from(s)); } };
}

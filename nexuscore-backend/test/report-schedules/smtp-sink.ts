// A minimal local SMTP server for tests: real SMTP conversations with nodemailer (EHLO, AUTH PLAIN/LOGIN, MAIL, RCPT,
// DATA), recording what it received, with switchable failures: wrong password, a recipient rejected (550), a temporary
// refusal at MAIL FROM (451) N times, or the connection dropped in the middle of DATA (an ambiguous outcome).
// Listens on 127.0.0.1 only; no message ever leaves the machine.
import * as net from 'net';

export interface SinkMessage { from: string; to: string[]; data: string }
export interface SinkBehaviour {
  user: string;
  pass: string;
  rejectRcpt: string[];
  tempFailMail: number;
  dropInData: boolean;
}

export class SmtpSink {
  readonly messages: SinkMessage[] = [];
  readonly behaviour: SinkBehaviour = { user: 'reports@a.test', pass: 'secret-pass', rejectRcpt: [], tempFailMail: 0, dropInData: false };
  connections = 0;
  private server = net.createServer((s) => this.session(s));
  port = 0;

  async start() {
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', () => r()));
    this.port = (this.server.address() as net.AddressInfo).port;
    return this;
  }

  async stop() {
    await new Promise<void>((r) => this.server.close(() => r()));
  }

  reset() {
    this.messages.length = 0;
    Object.assign(this.behaviour, { rejectRcpt: [], tempFailMail: 0, dropInData: false, pass: 'secret-pass' });
  }

  private session(sock: net.Socket) {
    this.connections++;
    let buf = '';
    let mode: 'cmd' | 'data' | 'login-user' | 'login-pass' = 'cmd';
    let loginUser = '';
    let msg: SinkMessage = { from: '', to: [], data: '' };
    const send = (l: string) => sock.write(l + '\r\n');
    const okCreds = (u: string, p: string) => u === this.behaviour.user && p === this.behaviour.pass;
    send('220 sink.test ESMTP');
    sock.on('error', () => undefined);
    sock.on('data', (chunk) => {
      buf += chunk.toString('latin1');
      for (;;) {
        if (mode === 'data') {
          const end = buf.indexOf('\r\n.\r\n');
          if (this.behaviour.dropInData) {
            sock.destroy();
            return;
          }
          if (end < 0) return;
          msg.data = buf.slice(0, end);
          buf = buf.slice(end + 5);
          this.messages.push(msg);
          msg = { from: '', to: [], data: '' };
          mode = 'cmd';
          send('250 2.0.0 Ok: queued as SINK' + this.messages.length);
          continue;
        }
        const i = buf.indexOf('\r\n');
        if (i < 0) return;
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        if (mode === 'login-user') { loginUser = Buffer.from(line, 'base64').toString(); mode = 'login-pass'; send('334 UGFzc3dvcmQ6'); continue; }
        if (mode === 'login-pass') {
          mode = 'cmd';
          send(okCreds(loginUser, Buffer.from(line, 'base64').toString()) ? '235 2.7.0 Authentication successful' : '535 5.7.8 Authentication credentials invalid');
          continue;
        }
        const up = line.toUpperCase();
        if (up.startsWith('EHLO')) { sock.write('250-sink.test\r\n250-AUTH PLAIN LOGIN\r\n250 8BITMIME\r\n'); }
        else if (up.startsWith('HELO')) send('250 sink.test');
        else if (up.startsWith('AUTH PLAIN')) {
          const parts = Buffer.from(line.slice(11).trim(), 'base64').toString().split('\u0000');
          send(okCreds(parts[1], parts[2]) ? '235 2.7.0 Authentication successful' : '535 5.7.8 Authentication credentials invalid');
        } else if (up.startsWith('AUTH LOGIN')) { mode = 'login-user'; send('334 VXNlcm5hbWU6'); }
        else if (up.startsWith('MAIL FROM')) {
          if (this.behaviour.tempFailMail > 0) { this.behaviour.tempFailMail--; send('451 4.3.0 Try again later'); }
          else { msg.from = line.slice(10).replace(/[<>]/g, '').trim(); send('250 2.1.0 Ok'); }
        } else if (up.startsWith('RCPT TO')) {
          const to = line.slice(8).replace(/[<>]/g, '').trim().toLowerCase();
          if (this.behaviour.rejectRcpt.includes(to)) send('550 5.1.1 No such user');
          else { msg.to.push(to); send('250 2.1.5 Ok'); }
        } else if (up === 'DATA') { mode = 'data'; send('354 End data with <CR><LF>.<CR><LF>'); }
        else if (up === 'RSET') { msg = { from: '', to: [], data: '' }; send('250 Ok'); }
        else if (up === 'NOOP') send('250 Ok');
        else if (up === 'QUIT') { send('221 Bye'); sock.end(); return; }
        else send('502 5.5.2 Command not recognized');
      }
    });
  }
}

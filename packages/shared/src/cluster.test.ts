import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseCluster } from './cluster.ts';

const valid = `
name: test
hosts:
  head: { address: 10.0.0.1, root: /srv/lab }
  n1: { address: 10.0.0.2, ssh: n1, root: /srv/lab }
lb: { host: head, bind: 127.0.0.1, port: 8080, cores: 0 }
loadgen: { host: head }
backends:
  - { id: B1, host: n1, port: 9101, workers: 3, speed: 1 }
  - { id: B2, host: n1, port: 9102, workers: 3, speed: 1.36, cores: "3-5" }
`;

test('อ่านไฟล์ cluster และเติมค่าเริ่มต้นให้', () => {
  const c = parseCluster(valid);
  assert.equal(c.backends[1]!.host.address, '10.0.0.2');
  assert.equal(c.backends[1]!.cores, '3-5');
  assert.equal(c.lb.cores, '0');
  assert.equal(c.hosts[1]!.app, '/srv/lab/app');
  assert.equal(c.hosts[1]!.node, '/srv/lab/tools/node/bin/node');
});

test('ไฟล์ที่ผิดต้องบอกว่าผิดตรงไหน', () => {
  assert.throws(() => parseCluster(valid.replace('host: n1, port: 9102', 'host: n9, port: 9102')), /backends\[1\]: unknown host "n9"/);
  assert.throws(() => parseCluster(valid.replace('port: 9102', 'port: 9101')), /share the same address/);
  assert.throws(() => parseCluster(valid.replace('id: B2', 'id: B1')), /share the same id/);
  assert.throws(() => parseCluster(valid.replace('speed: 1.36', 'speed: fast')), /backends\[1\]\.speed/);
});

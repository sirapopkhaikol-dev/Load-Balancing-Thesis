import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { Cluster, HostConfig } from '#shared/cluster.ts';
import { deploy, resolveRef } from './deploy.ts';

// จำลอง GitHub ด้วย bare repo และจำลอง 2 เครื่องด้วย 2 โฟลเดอร์
const tmp = mkdtempSync(join(tmpdir(), 'deploy-'));
after(() => rmSync(tmp, { recursive: true, force: true }));
const git = (dir: string, ...args: string[]) =>
  execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

const github = join(tmp, 'github.git');
const dev = join(tmp, 'dev');
execFileSync('git', ['init', '-q', '--bare', '-b', 'main', github]);
execFileSync('git', ['clone', '-q', github, dev], { stdio: 'ignore' });
const commit = (text: string) => {
  writeFileSync(join(dev, 'code.txt'), text);
  git(dev, 'add', '.');
  git(dev, 'commit', '-q', '-m', text);
  return git(dev, 'rev-parse', 'HEAD');
};
git(dev, 'checkout', '-q', '-B', 'main');
const v1 = commit('v1');
git(dev, 'push', '-q', 'origin', 'main');

const host = (name: string): HostConfig => {
  const root = join(tmp, name);
  mkdirSync(join(root, 'app'), { recursive: true });
  return { name, address: '', ssh: null, root, app: join(root, 'app'), node: process.execPath };
};
const hosts = [host('a'), host('b')];
const cluster = { repo: github, hosts, lb: { host: hosts[0] }, loadgen: { host: hosts[0] } } as unknown as Cluster;
const code = () => hosts.map((h) => readFileSync(join(h.app, 'code.txt'), 'utf8'));

test('ทุกเครื่องได้ commit เดียวกัน และย้อนกลับไป commit เก่าได้', async () => {
  await deploy(cluster, await resolveRef(dev, 'main'));
  assert.deepEqual(code(), ['v1', 'v1']);

  commit('v2');
  git(dev, 'push', '-q', 'origin', 'main');
  await deploy(cluster, await resolveRef(dev, 'main'));
  assert.deepEqual(code(), ['v2', 'v2']);

  await deploy(cluster, await resolveRef(dev, v1.slice(0, 7)));
  assert.deepEqual(code(), ['v1', 'v1']);
});

test('ยึดของบน GitHub ไม่ใช่ commit ที่ยังไม่ได้ push', async () => {
  const pushed = git(dev, 'rev-parse', 'origin/main');
  commit('ยังไม่ได้ push');
  assert.equal(await resolveRef(dev, 'main'), pushed);
  await assert.rejects(resolveRef(dev, 'no-such-branch'), /no-such-branch/);

  git(dev, 'checkout', '-q', '-b', 'feature/x');
  const feature = commit('งานใหม่');
  await assert.rejects(resolveRef(dev, 'feature/x'), /ยังไม่ได้ push/);
  await assert.rejects(resolveRef(dev, feature), /ยังไม่ได้ push/);
  git(dev, 'push', '-q', 'origin', 'feature/x');
  assert.equal(await resolveRef(dev, 'feature/x'), feature);
});

test('มีคนแก้ไฟล์ใน app โดยตรง ต้องหยุดและไม่ทับงานนั้น', async () => {
  const edited = join(hosts[1]!.app, 'code.txt');
  writeFileSync(edited, 'แก้มือ');
  await assert.rejects(async () => deploy(cluster, await resolveRef(dev, 'main')), /ถูกแก้โดยตรง/);
  assert.equal(readFileSync(edited, 'utf8'), 'แก้มือ');
});

import type { Cluster, HostConfig } from '#shared/cluster.ts';
import { quote, runOn } from './shell.ts';

/** หาว่า ref ที่สั่ง (ชื่อ branch หรือ commit) คือ commit ไหน โดยยึดของบน GitHub ไม่ใช่ของในเครื่อง */
export async function resolveRef(repoDir: string, ref: string): Promise<string> {
  const here = { name: 'local', ssh: null } as unknown as HostConfig;
  return runOn(here, `
set -eu
cd ${quote(repoDir)}
git fetch -q --prune origin
sha=$(git rev-parse --verify -q ${quote(`origin/${ref}^{commit}`)} || git rev-parse --verify -q ${quote(`${ref}^{commit}`)}) || {
  echo "ไม่พบ branch หรือ commit ชื่อ" ${quote(ref)} >&2; exit 1; }
[ -n "$(git branch -r --contains "$sha")" ] || {
  echo ${quote(ref)} "ยังไม่ได้ push ขึ้น GitHub สั่ง git push ก่อน แล้ว deploy ใหม่" >&2; exit 1; }
echo "$sha"
`);
}

/** ทำให้โฟลเดอร์ app บนทุกเครื่องเป็น commit เดียวกัน */
export async function deploy(cluster: Cluster, sha: string): Promise<void> {
  if (!cluster.repo) throw new Error('this cluster file has no "repo", there is nothing to deploy from');
  const needsPackages = new Set([cluster.lb.host, cluster.loadgen.host]);
  await Promise.all(cluster.hosts.map((host) => runOn(host, deployScript(host, cluster.repo!, sha, needsPackages.has(host)), 180_000)));
}

function deployScript(host: HostConfig, repo: string, sha: string, installPackages: boolean): string {
  return `
set -eu
root=${quote(host.root)} app=${quote(host.app)} sha=${quote(sha)}
export GIT_TERMINAL_PROMPT=0
export GIT_SSH_COMMAND="ssh -i $root/keys/github_deploy -o IdentitiesOnly=yes -o BatchMode=yes -o UserKnownHostsFile=$root/keys/known_hosts"
[ -d "$app/.git" ] || git clone -q ${quote(repo)} "$app"
cd "$app"
git remote set-url origin ${quote(repo)}
if [ -n "$(git status --porcelain)" ]; then
  echo "มีไฟล์ใน $app ถูกแก้โดยตรง ย้ายการแก้ไขไปที่ dev/ ก่อน แล้ว deploy ใหม่" >&2
  git status --short >&2; exit 1
fi
git cat-file -e "$sha^{commit}" 2>/dev/null || git fetch -q origin
git checkout -q --detach "$sha"
${installPackages ? `
# ติดตั้ง package เฉพาะเครื่องที่รัน LB กับตัวยิงโหลด ส่วน backend ใช้แค่ของที่มากับ Node
if [ -f package-lock.json ] && ! cmp -s package-lock.json "$root/run/installed-lock.json"; then
  export PATH="$(dirname ${quote(host.node)}):$PATH" npm_config_cache="$root/tools/npm-cache"
  npm ci --omit=dev --no-audit --no-fund --silent
  mkdir -p "$root/run"; cp package-lock.json "$root/run/installed-lock.json"
fi` : ''}
`;
}
